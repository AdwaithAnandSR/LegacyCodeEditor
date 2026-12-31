import type { SyntaxLanguage } from "editor-engine";

import { useEditorPreferences } from "../../store/useEditorPreferences";
import { createDocumentStore } from "../documentStore";
import { SAMPLE_CODE, SAMPLE_DOCUMENT_NAME } from "../sampleDocument";
import type { PersistedWorkspaceSession } from "../sessionStorage";
import {
  createWorkspaceSession,
  type WorkspaceDraftStorage,
  type WorkspaceSession,
  type WorkspaceSessionMetadataStorage,
} from "../workspaceSession";

jest.mock("../../editor/EditorStateManager", () => ({
  EditorStateManager: class MockEditorStateManager {},
}));

jest.mock("../fileService", () => ({
  readTextDocumentContent: jest.fn(),
}));

jest.mock("../documentAccess", () => ({
  getDocumentUriAccess: jest.fn(),
  releaseDocumentUriAccess: jest.fn(),
}));

jest.mock("../sessionStorage", () => ({
  readWorkspaceSession: jest.fn(),
  writeWorkspaceSession: jest.fn(),
  clearWorkspaceSession: jest.fn(),
}));

jest.mock("../recoveryStorage", () => ({
  readRecoveryDraft: jest.fn(),
  writeRecoveryDraft: jest.fn(),
  removeRecoveryDraft: jest.fn(),
}));

class FakeManager {
  content = "";
  language: SyntaxLanguage = "javascript";
  insertSpaces = true;
  lineEnding: "lf" | "crlf" = "lf";
  modified = false;
  disposed = false;
  cursorLine = 1;
  cursorColumn = 0;
  scrollOffset = { x: 0, y: 0 };
  onChange: (() => void) | null = null;
  onContentChange: (() => void) | null = null;
  onViewStateChange: (() => void) | null = null;

  loadContent(content: string) {
    this.content = content;
    this.modified = false;
  }

  getContent() {
    return this.content;
  }

  setLanguage(language: SyntaxLanguage) {
    this.language = language;
  }

  applyPreferences(preferences: { insertSpaces?: boolean; lineEnding?: "lf" | "crlf" }) {
    if (preferences.insertSpaces !== undefined) {
      this.insertSpaces = preferences.insertSpaces;
    }
    if (preferences.lineEnding !== undefined) {
      this.lineEnding = preferences.lineEnding;
    }
  }

  markSaved() {
    this.modified = false;
    this.onChange?.();
  }

  isModified() {
    return this.modified;
  }

  setOnDocumentChange(callback: (() => void) | null) {
    this.onChange = callback;
  }

  setOnContentChange(callback: (() => void) | null) {
    this.onContentChange = callback;
  }

  setOnViewStateChange(callback: (() => void) | null) {
    this.onViewStateChange = callback;
  }

  notifyViewStateChange() {
    this.onViewStateChange?.();
  }

  setCursor(line: number, column: number) {
    this.cursorLine = line;
    this.cursorColumn = column;
  }

  dispose() {
    this.disposed = true;
  }

  requestDispose() {
    this.dispose();
  }

  edit(text: string) {
    this.content += text;
    this.modified = true;
    this.onChange?.();
    this.onContentChange?.();
  }
}

interface HarnessOptions {
  session?: PersistedWorkspaceSession | null;
  drafts?: Record<string, string>;
  files?: Record<string, string>;
  debounceMs?: number;
}

const activeSessions: WorkspaceSession[] = [];

function createHarness(options: HarnessOptions = {}) {
  const managers: FakeManager[] = [];
  const store = createDocumentStore({
    createManager: () => {
      const manager = new FakeManager();
      managers.push(manager);
      return manager as never;
    },
    createId: (() => {
      let counter = 0;
      return () => `doc-${++counter}`;
    })(),
  });

  let stored: PersistedWorkspaceSession | null = options.session ?? null;
  const drafts = new Map(Object.entries(options.drafts ?? {}));
  const files = new Map(Object.entries(options.files ?? {}));

  const metadata: WorkspaceSessionMetadataStorage = {
    read: jest.fn(() => stored),
    write: jest.fn((session: PersistedWorkspaceSession) => {
      stored = session;
    }),
    clear: jest.fn(() => {
      stored = null;
    }),
  };

  const draftStorage: jest.Mocked<WorkspaceDraftStorage> = {
    write: jest.fn((id: string, content: string) => {
      drafts.set(id, content);
    }),
    read: jest.fn(async (id: string) => (drafts.has(id) ? drafts.get(id)! : null)),
    remove: jest.fn((id: string) => {
      drafts.delete(id);
    }),
  };

  const readUriContent = jest.fn(async (uri: string) => {
    const content = files.get(uri);
    if (content === undefined) throw new Error(`Missing file: ${uri}`);
    return content;
  });
  const getUriAccess = jest.fn(
    (_uri: string): { canRead: boolean; canWrite: boolean } | null => ({
      canRead: true,
      canWrite: true,
    }),
  );
  const releaseUriAccess = jest.fn();

  const session = createWorkspaceSession({
    store,
    metadata,
    drafts: draftStorage,
    readUriContent,
    getUriAccess,
    releaseUriAccess,
    debounceMs: options.debounceMs ?? 800,
  });
  activeSessions.push(session);

  return {
    store,
    managers,
    metadata,
    draftStorage,
    drafts,
    readUriContent,
    getUriAccess,
    releaseUriAccess,
    session,
    getMetadata: () => stored,
    setMetadata: (next: PersistedWorkspaceSession | null) => {
      stored = next;
    },
  };
}

beforeEach(() => {
  jest.useFakeTimers();
  useEditorPreferences.getState().resetPreferences();
  activeSessions.length = 0;
});

afterEach(() => {
  for (const session of activeSessions.splice(0)) {
    session.stop();
  }
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("workspace session restore", () => {
  test("restores clean files, dirty drafts, untitled drafts, and skips stale URIs", async () => {
    const harness = createHarness({
      session: {
        version: 1,
        activeId: "doc-2",
        untitledCounter: 5,
        documents: [
          {
            id: "doc-1",
            title: "notes.ts",
            uri: "file:///notes.ts",
            language: "typescript",
            isDirty: false,
            canWrite: true,
            hasDraft: false,
            cursorLine: 2,
            cursorColumn: 3,
            scrollX: 10,
            scrollY: 20,
          },
          {
            id: "doc-2",
            title: "external.ts",
            uri: "content://provider/doc/2",
            language: "typescript",
            isDirty: true,
            canWrite: true,
            hasDraft: true,
          },
          {
            id: "doc-3",
            title: "missing.ts",
            uri: "file:///missing.ts",
            language: "typescript",
            isDirty: false,
            canWrite: true,
            hasDraft: false,
          },
          {
            id: "doc-4",
            title: "sample.ts",
            uri: null,
            language: "typescript",
            isDirty: false,
            canWrite: true,
            hasDraft: true,
          },
          {
            id: "doc-5",
            title: "revoked.json",
            uri: "content://provider/revoked",
            language: "json",
            isDirty: false,
            canWrite: true,
            hasDraft: false,
          },
        ],
      },
      drafts: {
        "doc-2": "draft content",
        "doc-4": "sample content",
      },
      files: {
        "file:///notes.ts": "disk content",
      },
    });
    harness.getUriAccess.mockImplementation((uri: string) =>
      uri === "content://provider/doc/2"
        ? { canRead: true, canWrite: false }
        : { canRead: true, canWrite: true },
    );
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});

    const result = await harness.session.restore();

    expect(result).toEqual({
      restoredCount: 3,
      recoveredDirtyTitles: ["external.ts"],
      skippedTitles: ["missing.ts", "revoked.json"],
      lostChangesTitles: [],
    });

    const state = harness.store.getState();
    expect(state.documents.map((doc) => doc.id)).toEqual(["doc-1", "doc-2", "doc-4"]);
    expect(state.activeId).toBe("doc-2");
    expect(state.untitledCounter).toBe(5);

    const clean = state.documents[0];
    expect(clean).toMatchObject({
      title: "notes.ts",
      uri: "file:///notes.ts",
      isDirty: false,
      forceDirty: false,
      canWrite: true,
    });
    expect(clean.stateManager.getContent()).toBe("disk content");
    expect(clean.stateManager.cursorLine).toBe(2);
    expect(clean.stateManager.cursorColumn).toBe(3);
    expect(clean.stateManager.scrollOffset).toEqual({ x: 10, y: 20 });

    const dirty = state.documents[1];
    expect(dirty).toMatchObject({
      title: "external.ts",
      uri: "content://provider/doc/2",
      isDirty: true,
      forceDirty: true,
      canWrite: false,
    });
    expect(dirty.stateManager.getContent()).toBe("draft content");
    expect(harness.readUriContent).not.toHaveBeenCalledWith(
      "content://provider/doc/2",
      "external.ts",
    );

    const untitled = state.documents[2];
    expect(untitled).toMatchObject({
      title: "sample.ts",
      uri: null,
      isDirty: false,
      forceDirty: false,
    });
    expect(untitled.stateManager.getContent()).toBe("sample content");

    expect(harness.releaseUriAccess).toHaveBeenCalledWith("content://provider/revoked");
    expect(harness.drafts.has("doc-2")).toBe(true);
    expect(harness.drafts.has("doc-4")).toBe(true);
    expect(harness.drafts.has("doc-3")).toBe(false);

    expect(harness.getMetadata()).toMatchObject({
      version: 1,
      activeId: "doc-2",
      untitledCounter: 5,
    });
    expect(harness.getMetadata()?.documents.map((doc) => [doc.id, doc.hasDraft, doc.isDirty])).toEqual([
      ["doc-1", false, false],
      ["doc-2", true, true],
      ["doc-4", true, false],
    ]);
    expect(warn).toHaveBeenCalled();
  });

  test("falls back to the saved file when a dirty draft is missing and reports lost changes", async () => {
    const harness = createHarness({
      session: {
        version: 1,
        activeId: "doc-1",
        untitledCounter: 0,
        documents: [
          {
            id: "doc-1",
            title: "notes.ts",
            uri: "file:///notes.ts",
            language: "typescript",
            isDirty: true,
            canWrite: true,
            hasDraft: true,
          },
        ],
      },
      drafts: {},
      files: { "file:///notes.ts": "saved content" },
    });

    const result = await harness.session.restore();

    expect(result).toEqual({
      restoredCount: 1,
      recoveredDirtyTitles: [],
      skippedTitles: [],
      lostChangesTitles: ["notes.ts"],
    });
    expect(harness.store.getState().documents[0]).toMatchObject({
      isDirty: false,
      forceDirty: false,
    });
    expect(harness.store.getState().documents[0].stateManager.getContent()).toBe("saved content");
    expect(harness.draftStorage.remove).toHaveBeenCalledWith("doc-1");
  });

  test("drops the legacy auto-created sample document so the workspace is empty", async () => {
    const harness = createHarness({
      session: {
        version: 1,
        activeId: "doc-1",
        untitledCounter: 1,
        documents: [
          {
            id: "doc-1",
            title: SAMPLE_DOCUMENT_NAME,
            uri: null,
            language: "typescript",
            isDirty: false,
            canWrite: true,
            hasDraft: true,
          },
        ],
      },
      drafts: { "doc-1": SAMPLE_CODE },
    });

    const result = await harness.session.restore();

    expect(result).toEqual({
      restoredCount: 0,
      recoveredDirtyTitles: [],
      skippedTitles: [],
      lostChangesTitles: [],
    });
    expect(harness.store.getState().documents).toHaveLength(0);
    expect(harness.store.getState().activeId).toBeNull();
    expect(harness.drafts.has("doc-1")).toBe(false);
    expect(harness.metadata.clear).toHaveBeenCalled();
  });

  test("keeps a legitimate empty untitled main.ts document", async () => {
    const harness = createHarness({
      session: {
        version: 1,
        activeId: "doc-1",
        untitledCounter: 1,
        documents: [
          {
            id: "doc-1",
            title: SAMPLE_DOCUMENT_NAME,
            uri: null,
            language: "typescript",
            isDirty: false,
            canWrite: true,
            hasDraft: false,
          },
        ],
      },
    });

    const result = await harness.session.restore();

    expect(result.restoredCount).toBe(1);
    expect(harness.store.getState().documents).toHaveLength(1);
    expect(harness.store.getState().documents[0]).toMatchObject({
      id: "doc-1",
      title: SAMPLE_DOCUMENT_NAME,
      isDirty: false,
    });
    expect(harness.store.getState().documents[0].stateManager.getContent()).toBe("");
    expect(harness.metadata.clear).not.toHaveBeenCalled();
  });

  test("keeps a legacy sample document that has unsaved edits", async () => {
    const harness = createHarness({
      session: {
        version: 1,
        activeId: "doc-1",
        untitledCounter: 1,
        documents: [
          {
            id: "doc-1",
            title: SAMPLE_DOCUMENT_NAME,
            uri: null,
            language: "typescript",
            isDirty: true,
            canWrite: true,
            hasDraft: true,
          },
        ],
      },
      drafts: { "doc-1": "my edits" },
    });

    const result = await harness.session.restore();

    expect(result.restoredCount).toBe(1);
    expect(result.recoveredDirtyTitles).toEqual([SAMPLE_DOCUMENT_NAME]);
    expect(harness.store.getState().documents[0].stateManager.getContent()).toBe("my edits");
  });

  test("retries restore after a failed attempt without leaking partial state", async () => {
    const harness = createHarness({
      session: {
        version: 1,
        activeId: "doc-1",
        untitledCounter: 1,
        documents: [
          {
            id: "doc-1",
            title: "notes.ts",
            uri: null,
            language: "typescript",
            isDirty: true,
            canWrite: true,
            hasDraft: true,
          },
          {
            id: "doc-2",
            title: "second.ts",
            uri: null,
            language: "typescript",
            isDirty: true,
            canWrite: true,
            hasDraft: true,
          },
        ],
      },
      drafts: { "doc-1": "recovered", "doc-2": "second draft" },
    });
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const originalCreate = harness.store.getState().createDocument;
    jest
      .spyOn(harness.store.getState(), "createDocument")
      .mockImplementationOnce((options) => originalCreate(options))
      .mockImplementationOnce(() => {
        throw new Error("manager failed");
      });

    await expect(harness.session.restore()).resolves.toEqual({
      restoredCount: 0,
      recoveredDirtyTitles: [],
      skippedTitles: [],
      lostChangesTitles: [],
    });
    expect(harness.store.getState().documents).toHaveLength(0);
    expect(harness.drafts.has("doc-1")).toBe(true);
    expect(harness.drafts.has("doc-2")).toBe(true);
    expect(warn).toHaveBeenCalled();

    const retry = await harness.session.restore();
    expect(retry.restoredCount).toBe(2);
    expect(harness.store.getState().documents.map((doc) => doc.title)).toEqual([
      "notes.ts",
      "second.ts",
    ]);
    expect(harness.store.getState().documents[0].stateManager.getContent()).toBe("recovered");
    expect(harness.drafts.has("doc-1")).toBe(true);
    expect(harness.drafts.has("doc-2")).toBe(true);
  });

  test("allows restore again after stop and restart", async () => {
    const harness = createHarness({
      session: {
        version: 1,
        activeId: "doc-1",
        untitledCounter: 0,
        documents: [
          {
            id: "doc-1",
            title: "first.ts",
            uri: null,
            language: "typescript",
            isDirty: false,
            canWrite: true,
            hasDraft: false,
          },
        ],
      },
    });
    await harness.session.restore();
    expect(harness.store.getState().documents[0].title).toBe("first.ts");

    harness.session.stop();
    harness.store.getState().closeDocument("doc-1");
    harness.setMetadata({
      version: 1,
      activeId: "doc-2",
      untitledCounter: 0,
      documents: [
        {
          id: "doc-2",
          title: "second.ts",
          uri: null,
          language: "typescript",
          isDirty: false,
          canWrite: true,
          hasDraft: false,
        },
      ],
    });

    const result = await harness.session.restore();
    expect(result.restoredCount).toBe(1);
    expect(harness.store.getState().documents[0].title).toBe("second.ts");
  });

  test("does not overwrite an existing workspace when restore is called again", async () => {
    const harness = createHarness({
      session: {
        version: 1,
        activeId: "doc-1",
        untitledCounter: 0,
        documents: [
          {
            id: "doc-1",
            title: "notes.ts",
            uri: null,
            language: "typescript",
            isDirty: false,
            canWrite: true,
            hasDraft: false,
          },
        ],
      },
    });
    await harness.session.restore();
    const request = harness.session.restore();
    await expect(request).resolves.toMatchObject({ restoredCount: 1 });
    expect(harness.store.getState().documents).toHaveLength(1);
  });
});

describe("workspace autosave and recovery", () => {
  test("debounces draft writes, flushes on background, and clears drafts on save", async () => {
    const harness = createHarness();
    await harness.session.restore();

    const id = harness.store.getState().createDocument({
      title: "notes.ts",
      content: "saved",
      uri: "file:///notes.ts",
      saved: true,
    });
    const manager = harness.managers[0];

    manager.edit(" edited");
    expect(harness.draftStorage.write).not.toHaveBeenCalled();

    jest.advanceTimersByTime(799);
    expect(harness.draftStorage.write).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(harness.draftStorage.write).toHaveBeenCalledWith(id, "saved edited");
    expect(harness.drafts.get(id)).toBe("saved edited");
    expect(harness.getMetadata()?.documents[0]).toMatchObject({
      isDirty: true,
      hasDraft: true,
      uri: "file:///notes.ts",
    });

    manager.edit("!");
    expect(harness.drafts.get(id)).toBe("saved edited");
    harness.session.handleAppStateChange("background");
    await harness.session.flush();
    expect(harness.drafts.get(id)).toBe("saved edited!");
    expect(harness.getMetadata()?.documents[0]).toMatchObject({
      isDirty: true,
      hasDraft: true,
    });

    harness.store.getState().markDocumentSaved(id);
    expect(harness.drafts.has(id)).toBe(false);
    expect(harness.store.getState().documents[0]).toMatchObject({
      isDirty: false,
      forceDirty: false,
    });
    expect(harness.metadata.write).not.toHaveBeenCalledWith(
      expect.objectContaining({
        documents: [expect.objectContaining({ id, isDirty: false, hasDraft: false })],
      }),
    );
    await jest.advanceTimersByTimeAsync(800);
    expect(harness.getMetadata()?.documents[0]).toMatchObject({
      isDirty: false,
      hasDraft: false,
    });
  });

  test("persists cursor and scroll view state changes without document store updates", async () => {
    const harness = createHarness();
    await harness.session.restore();
    const id = harness.store.getState().createDocument({
      title: "notes.ts",
      content: "one\ntwo",
      saved: true,
    });
    await jest.advanceTimersByTimeAsync(800);
    jest.mocked(harness.metadata.write).mockClear();

    const manager = harness.managers[0];
    manager.cursorLine = 2;
    manager.cursorColumn = 1;
    manager.scrollOffset = { x: 6, y: 140 };
    manager.notifyViewStateChange();

    expect(harness.metadata.write).not.toHaveBeenCalled();
    jest.advanceTimersByTime(799);
    expect(harness.metadata.write).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);

    expect(harness.metadata.write).toHaveBeenCalledTimes(1);
    expect(harness.getMetadata()?.documents[0]).toMatchObject({
      id,
      cursorLine: 2,
      cursorColumn: 1,
      scrollX: 6,
      scrollY: 140,
    });
  });

  test("coalesces metadata writes across rapid store changes", async () => {
    const harness = createHarness();
    await harness.session.restore();
    jest.mocked(harness.metadata.write).mockClear();

    const first = harness.store.getState().openDocument({
      name: "one.ts",
      uri: "file:///one.ts",
      content: "one",
      canWrite: true,
    });
    const second = harness.store.getState().openDocument({
      name: "two.ts",
      uri: "file:///two.ts",
      content: "two",
      canWrite: true,
    });
    harness.store.getState().setActiveDocument(first);
    harness.store.getState().setActiveDocument(second);

    expect(harness.metadata.write).not.toHaveBeenCalled();
    jest.advanceTimersByTime(800);
    expect(harness.metadata.write).toHaveBeenCalledTimes(1);
    expect(harness.getMetadata()).toMatchObject({
      activeId: second,
      documents: [
        { id: first, title: "one.ts" },
        { id: second, title: "two.ts" },
      ],
    });
  });

  test("recovers an autosaved draft after a simulated process kill and keeps it dirty", async () => {
    const first = createHarness({
      files: { "file:///notes.ts": "saved" },
    });
    await first.session.restore();
    const id = first.store.getState().createDocument({
      title: "notes.ts",
      content: "saved",
      uri: "file:///notes.ts",
      saved: true,
    });
    first.managers[0].edit(" changed");
    await jest.advanceTimersByTimeAsync(800);
    expect(first.drafts.get(id)).toBe("saved changed");

    first.session.stop();
    const snapshot = JSON.parse(JSON.stringify(first.getMetadata())) as PersistedWorkspaceSession;
    const draftsSnapshot = Object.fromEntries(first.drafts.entries());

    const second = createHarness({
      session: snapshot,
      drafts: draftsSnapshot,
      files: { "file:///notes.ts": "saved" },
    });
    const result = await second.session.restore();

    expect(result.recoveredDirtyTitles).toEqual(["notes.ts"]);
    expect(second.readUriContent).not.toHaveBeenCalled();
    const restored = second.store.getState().documents[0];
    expect(restored).toMatchObject({
      id,
      uri: "file:///notes.ts",
      isDirty: true,
      forceDirty: true,
    });
    expect(restored.stateManager.getContent()).toBe("saved changed");

    second.store.getState().markDocumentSaved(id);
    expect(second.store.getState().documents[0]).toMatchObject({
      isDirty: false,
      forceDirty: false,
    });
    expect(second.drafts.has(id)).toBe(false);
    await jest.advanceTimersByTimeAsync(800);
    expect(second.getMetadata()?.documents[0]).toMatchObject({
      isDirty: false,
      hasDraft: false,
    });
  });

  test("restores content-provider drafts read-only when access is unknown", async () => {
    const harness = createHarness({
      session: {
        version: 1,
        activeId: "doc-1",
        untitledCounter: 0,
        documents: [
          {
            id: "doc-1",
            title: "external.ts",
            uri: "content://provider/doc/unknown",
            language: "typescript",
            isDirty: true,
            canWrite: true,
            hasDraft: true,
          },
        ],
      },
      drafts: { "doc-1": "draft content" },
    });
    harness.getUriAccess.mockReturnValue(null);

    const result = await harness.session.restore();

    expect(result.recoveredDirtyTitles).toEqual(["external.ts"]);
    expect(harness.store.getState().documents[0]).toMatchObject({
      id: "doc-1",
      uri: "content://provider/doc/unknown",
      forceDirty: true,
      canWrite: false,
    });
    expect(harness.store.getState().documents[0].stateManager.getContent()).toBe(
      "draft content",
    );
  });

  test("removes drafts and releases persisted URI access when a document closes or changes URI", async () => {
    const harness = createHarness();
    await harness.session.restore();
    const id = harness.store.getState().createDocument({
      title: "external.ts",
      content: "base",
      uri: "content://provider/doc/1",
      saved: true,
    });
    harness.managers[0].edit(" edit");
    await jest.advanceTimersByTimeAsync(800);
    expect(harness.drafts.has(id)).toBe(true);

    harness.store.getState().markDocumentSaved(id, {
      title: "external-copy.ts",
      uri: "file:///app/documents/external-copy.ts",
      canWrite: true,
    });
    expect(harness.drafts.has(id)).toBe(false);
    expect(harness.releaseUriAccess).toHaveBeenCalledWith("content://provider/doc/1");
    expect(harness.drafts.size).toBe(0);
  });

  test("writes metadata hasDraft only after asynchronous draft persistence completes", async () => {
    const harness = createHarness();
    await harness.session.restore();
    const id = harness.store.getState().createDocument({
      title: "notes.ts",
      content: "saved",
      uri: "file:///notes.ts",
      saved: true,
    });
    const manager = harness.managers[0];
    let finishWrite!: () => void;
    harness.draftStorage.write.mockImplementationOnce(
      (targetId: string, content: string) =>
        new Promise<void>((resolve) => {
          finishWrite = () => {
            harness.drafts.set(targetId, content);
            resolve();
          };
        }),
    );

    manager.edit(" changed");
    await jest.advanceTimersByTimeAsync(800);
    expect(harness.draftStorage.write).toHaveBeenCalledWith(id, "saved changed");
    expect(harness.drafts.has(id)).toBe(false);
    expect(harness.getMetadata()?.documents[0]?.hasDraft).not.toBe(true);

    finishWrite();
    await harness.session.flush();
    expect(harness.drafts.get(id)).toBe("saved changed");
    expect(harness.getMetadata()?.documents[0]).toMatchObject({
      isDirty: true,
      hasDraft: true,
    });
  });

  test("removes an asynchronous draft write that finishes after the document is saved", async () => {
    const harness = createHarness();
    await harness.session.restore();
    const id = harness.store.getState().createDocument({
      title: "notes.ts",
      content: "saved",
      uri: "file:///notes.ts",
      saved: true,
    });
    const manager = harness.managers[0];
    let finishWrite!: () => void;
    harness.draftStorage.write.mockImplementationOnce(
      (targetId: string, content: string) =>
        new Promise<void>((resolve) => {
          finishWrite = () => {
            harness.drafts.set(targetId, content);
            resolve();
          };
        }),
    );

    manager.edit(" changed");
    await jest.advanceTimersByTimeAsync(800);
    expect(harness.draftStorage.write).toHaveBeenCalledWith(id, "saved changed");

    harness.store.getState().markDocumentSaved(id);
    expect(harness.drafts.has(id)).toBe(false);
    finishWrite();
    await harness.session.flush();

    expect(harness.drafts.has(id)).toBe(false);
    expect(harness.getMetadata()?.documents[0]).toMatchObject({
      isDirty: false,
      hasDraft: false,
    });
  });
});

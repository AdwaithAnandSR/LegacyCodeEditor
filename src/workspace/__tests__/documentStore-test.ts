import type { SyntaxLanguage } from "editor-engine";

import {
  useEditorPreferences,
} from "../../store/useEditorPreferences";
import {
  createDocumentStore,
  untitledTitle,
  type DocumentStoreDependencies,
} from "../documentStore";

jest.mock("../../editor/EditorStateManager", () => ({
  EditorStateManager: class MockEditorStateManager {},
}));

class FakeManager {
  content = "";
  language: SyntaxLanguage = "javascript";
  insertSpaces = true;
  lineEnding: "lf" | "crlf" = "lf";
  modified = false;
  disposed = false;
  disposeRequested = false;
  onChange: (() => void) | null = null;
  onContentChange: (() => void) | null = null;
  onViewStateChange: (() => void) | null = null;
  markSavedCalls = 0;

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
    this.markSavedCalls += 1;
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

  dispose() {
    this.disposed = true;
  }

  requestDispose() {
    this.disposeRequested = true;
  }

  edit(text: string) {
    this.content += text;
    this.modified = true;
    this.onChange?.();
    this.onContentChange?.();
  }
}

function makeStore() {
  const managers: FakeManager[] = [];
  const deps: DocumentStoreDependencies = {
    createManager: () => {
      const manager = new FakeManager();
      managers.push(manager);
      return manager as never;
    },
    createId: (() => {
      let id = 0;
      return () => `doc-${++id}`;
    })(),
  };
  return { store: createDocumentStore(deps), managers };
}

beforeEach(() => {
  useEditorPreferences.getState().resetPreferences();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("document store creation and opening", () => {
  test("creates untitled documents with language-appropriate names and activation", () => {
    const { store, managers } = makeStore();

    const firstId = store.getState().createDocument();
    const secondId = store.getState().createDocument({ language: "typescript" });
    const thirdId = store.getState().createDocument({ title: "src/main.ts", saved: true });

    const state = store.getState();
    expect(state.documents.map((doc) => [doc.id, doc.title, doc.language, doc.isDirty])).toEqual([
      [firstId, "untitled.js", "javascript", false],
      [secondId, "untitled-2.ts", "typescript", false],
      [thirdId, "main.ts", "typescript", false],
    ]);
    expect(state.activeId).toBe(thirdId);
    expect(state.untitledCounter).toBe(2);
    expect(managers).toHaveLength(3);
    expect(managers[1].language).toBe("typescript");
    expect(untitledTitle("json", 1)).toBe("untitled.json");
    expect(untitledTitle("json", 3)).toBe("untitled-3.json");
  });

  test("can create a background document without changing the active tab", () => {
    const { store } = makeStore();
    const first = store.getState().createDocument({ title: "one.js" });
    const second = store.getState().createDocument({
      title: "config.json",
      content: "{}",
      saved: true,
      activate: false,
    });

    expect(store.getState().activeId).toBe(first);
    expect(store.getState().documents).toHaveLength(2);
    expect(store.getState().documents[1]).toMatchObject({
      id: second,
      language: "json",
      isDirty: false,
      uri: null,
    });
  });

  test("openDocument detects language, marks content saved, and focuses duplicate URIs", () => {
    const { store } = makeStore();
    const opened = store.getState().openDocument({
      name: "hello.ts",
      uri: "content://provider/hello.ts",
      content: "const x = 1;",
    });
    const doc = store.getState().documents.find((candidate) => candidate.id === opened)!;

    expect(doc).toMatchObject({
      title: "hello.ts",
      language: "typescript",
      uri: "content://provider/hello.ts",
      isDirty: false,
    });
    expect(doc.stateManager.getContent()).toBe("const x = 1;");

    // Unsaved edits must be preserved when the same URI is picked again.
    (doc.stateManager as unknown as FakeManager).edit(" // edited");
    const activeBefore = store.getState().activeId;
    const other = store.getState().createDocument({ title: "other.js" });
    expect(store.getState().activeId).toBe(other);

    const reopened = store.getState().openDocument({
      name: "hello.ts",
      uri: "content://provider/hello.ts",
      content: "different content",
    });
    expect(reopened).toBe(opened);
    expect(store.getState().activeId).toBe(opened);
    expect(store.getState().documents).toHaveLength(2);
    expect(store.getState().documents[0].isDirty).toBe(true);
    expect(store.getState().documents[0].stateManager.getContent()).toBe(
      "const x = 1; // edited",
    );
    expect(activeBefore).toBe(opened);
  });

  test("openDocument respects an explicit language override", () => {
    const { store } = makeStore();
    const id = store.getState().openDocument({
      name: "notes.txt",
      uri: "content://provider/notes.txt",
      content: "{}",
      language: "json",
    });
    expect(store.getState().documents.find((doc) => doc.id === id)?.language).toBe("json");
  });

  test("defaults content-provider documents to read-only when access is unknown", () => {
    const { store } = makeStore();
    const contentId = store.getState().openDocument({
      name: "provider.ts",
      uri: "content://provider/unknown",
      content: "const x = 1;",
    });
    expect(
      store.getState().documents.find((doc) => doc.id === contentId)?.canWrite,
    ).toBe(false);

    const localId = store.getState().openDocument({
      name: "local.ts",
      uri: "file:///local.ts",
      content: "const y = 2;",
    });
    expect(
      store.getState().documents.find((doc) => doc.id === localId)?.canWrite,
    ).toBe(true);
  });

  test("tracks read-only external documents until saved as an editable copy", () => {
    const { store } = makeStore();
    const id = store.getState().openDocument({
      name: "readonly.ts",
      uri: "content://provider/readonly",
      content: "const x = 1;",
      canWrite: false,
    });
    expect(store.getState().documents.find((doc) => doc.id === id)?.canWrite).toBe(false);

    store.getState().markDocumentSaved(id, {
      title: "readonly-copy.ts",
      uri: "file:///app/documents/readonly-copy.ts",
      canWrite: true,
    });
    expect(store.getState().documents.find((doc) => doc.id === id)).toMatchObject({
      title: "readonly-copy.ts",
      uri: "file:///app/documents/readonly-copy.ts",
      canWrite: true,
      isDirty: false,
    });
  });

  test("preserves restored ids and keeps recovered drafts dirty until saved", () => {
    const { store } = makeStore();
    const restoredId = store.getState().createDocument({
      id: "doc-1",
      title: "restored.ts",
      content: "draft",
      uri: "file:///restored.ts",
      saved: true,
      forceDirty: true,
      activate: false,
    });
    expect(restoredId).toBe("doc-1");
    expect(store.getState().activeId).toBeNull();
    expect(store.getState().documents[0]).toMatchObject({
      id: "doc-1",
      isDirty: true,
      forceDirty: true,
    });

    // Generated ids must skip explicit ids already restored.
    const nextId = store.getState().createDocument({ title: "next.ts" });
    expect(nextId).toBe("doc-2");

    store.getState().markDocumentSaved("doc-1");
    expect(store.getState().documents[0]).toMatchObject({
      isDirty: false,
      forceDirty: false,
    });
  });

  test("forwards manager content changes for the matching document", () => {
    const { store, managers } = makeStore();
    const edits: string[] = [];
    store.setContentChangeHandler((id) => edits.push(id));
    const first = store.getState().createDocument({ title: "a.ts" });
    const second = store.getState().createDocument({ title: "b.ts" });

    managers[0].edit("a");
    managers[1].edit("b");

    expect(edits).toEqual([first, second]);
  });
});

describe("document store preferences", () => {
  test("applies current preferences to new documents and later updates to open documents", () => {
    useEditorPreferences.getState().setDefaultLanguage("json");
    useEditorPreferences.getState().setInsertSpaces(false);
    useEditorPreferences.getState().setLineEnding("crlf");
    const { store, managers } = makeStore();

    const first = store.getState().createDocument();
    expect(store.getState().documents[0]).toMatchObject({
      id: first,
      title: "untitled.json",
      language: "json",
    });
    expect(managers[0].language).toBe("json");
    expect(managers[0].insertSpaces).toBe(false);
    expect(managers[0].lineEnding).toBe("crlf");

    store.getState().applyPreferences({ insertSpaces: true, lineEnding: "lf" });
    expect(managers[0].insertSpaces).toBe(true);
    expect(managers[0].lineEnding).toBe("lf");
  });
});

describe("document store dirty state, saving and language", () => {
  test("tracks dirty state from manager edits and clears it on save", () => {
    const { store, managers } = makeStore();
    const id = store.getState().createDocument({
      title: "notes.ts",
      content: "initial",
      uri: "file:///notes.ts",
      saved: true,
    });
    const getDoc = () => store.getState().documents.find((doc) => doc.id === id)!;

    expect(getDoc().isDirty).toBe(false);
    managers[0].edit("!");
    expect(getDoc().isDirty).toBe(true);

    store.getState().markDocumentSaved(id);
    expect(getDoc().isDirty).toBe(false);
    expect(managers[0].markSavedCalls).toBe(2); // initial save + explicit save

    managers[0].edit("?");
    expect(getDoc().isDirty).toBe(true);
    store.getState().markDocumentSaved(id, {
      title: "renamed.json",
      uri: "file:///renamed.json",
      language: "json",
    });
    expect(getDoc()).toMatchObject({
      title: "renamed.json",
      uri: "file:///renamed.json",
      language: "json",
      isDirty: false,
    });
    expect(managers[0].language).toBe("json");
    expect(managers[0].markSavedCalls).toBe(3);
  });

  test("changes language without flagging the document dirty", () => {
    const { store, managers } = makeStore();
    const id = store.getState().createDocument({ title: "data.ts", content: "{}" });
    expect(store.getState().documents[0].isDirty).toBe(false);

    store.getState().setDocumentLanguage(id, "json");
    expect(managers[0].language).toBe("json");
    expect(store.getState().documents[0].language).toBe("json");
    expect(store.getState().documents[0].isDirty).toBe(false);

    managers[0].language = "typescript";
    store.getState().setDocumentLanguage(id, "json");
    expect(managers[0].language).toBe("typescript");
  });

  test("ignores metadata updates for closed or unknown documents", () => {
    const { store } = makeStore();
    const id = store.getState().createDocument({ title: "one.js" });
    expect(store.getState().setActiveDocument("unknown")).toBeUndefined();
    expect(store.getState().activeId).toBe(id);

    store.getState().closeDocument(id);
    expect(() => store.getState().markDocumentSaved(id)).not.toThrow();
    expect(() => store.getState().setDocumentLanguage(id, "json")).not.toThrow();
  });
});

describe("document store path migrations", () => {
  test("updates document URIs, titles, and languages after a rename or move", () => {
    const { store, managers } = makeStore();
    const renamedId = store.getState().openDocument({
      name: "main.ts",
      uri: "content://authority/document/primary%3AProject%2Fmain.ts",
      content: "const x = 1;",
    });
    const movedId = store.getState().openDocument({
      name: "util.ts",
      uri: "content://authority/document/primary%3AProject%2Fsrc%2Futil.ts",
      content: "export {};",
    });
    const untouchedId = store.getState().openDocument({
      name: "other.ts",
      uri: "content://authority/document/primary%3AOther%2Fother.ts",
      content: "other",
    });

    store.getState().updateDocumentPaths([
      {
        from: "content://authority/document/primary%3AProject%2Fmain.ts",
        to: "content://authority/document/primary%3AProject%2Fmain.json",
        title: "main.json",
      },
      {
        from: "content://authority/document/primary%3AProject%2Fsrc%2Futil.ts",
        to: "content://authority/document/primary%3AOther%2Futil.ts",
      },
    ]);

    const documents = store.getState().documents;
    const renamed = documents.find((doc) => doc.id === renamedId)!;
    const moved = documents.find((doc) => doc.id === movedId)!;
    const untouched = documents.find((doc) => doc.id === untouchedId)!;

    expect(renamed).toMatchObject({
      title: "main.json",
      language: "json",
      uri: "content://authority/document/primary%3AProject%2Fmain.json",
      isDirty: false,
    });
    expect(managers[0].language).toBe("json");

    expect(moved).toMatchObject({
      title: "util.ts",
      language: "typescript",
      uri: "content://authority/document/primary%3AOther%2Futil.ts",
      isDirty: false,
    });
    expect(untouched).toMatchObject({
      title: "other.ts",
      uri: "content://authority/document/primary%3AOther%2Fother.ts",
    });
  });

  test("detaches open documents under a deleted folder and marks them dirty", () => {
    const { store } = makeStore();
    const deletedId = store.getState().openDocument({
      name: "main.ts",
      uri: "content://authority/tree/primary%3AProject/document/primary%3AProject%2Fsrc%2Fmain.ts",
      content: "const x = 1;",
    });
    const cleanupId = store.getState().openDocument({
      name: "cleanup.ts",
      uri: "content://authority/tree/primary%3AProject/document/primary%3AProject%2Fsrc%2Fcleanup.ts",
      content: "export {};",
    });
    const outsideId = store.getState().openDocument({
      name: "outside.ts",
      uri: "content://authority/tree/primary%3AProject/document/primary%3AProject%2Fsrc2%2Foutside.ts",
      content: "outside",
    });

    store.getState().detachDocumentsUnder(
      "content://authority/tree/primary%3AProject/document/primary%3AProject%2Fsrc",
    );

    const documents = store.getState().documents;
    for (const id of [deletedId, cleanupId]) {
      expect(documents.find((doc) => doc.id === id)).toMatchObject({
        uri: null,
        canWrite: true,
        isDirty: true,
        forceDirty: true,
      });
    }
    expect(documents.find((doc) => doc.id === outsideId)).toMatchObject({
      uri: "content://authority/tree/primary%3AProject/document/primary%3AProject%2Fsrc2%2Foutside.ts",
      isDirty: false,
      forceDirty: false,
    });
  });
});

describe("document store tab switching and closing", () => {
  test("keeps separate manager instances per document when switching", () => {
    const { store, managers } = makeStore();
    const a = store.getState().createDocument({ title: "a.js", content: "a" });
    const b = store.getState().createDocument({ title: "b.js", content: "b" });
    managers[0].edit("1");
    managers[1].edit("2");

    store.getState().setActiveDocument(a);
    expect(store.getState().activeId).toBe(a);
    store.getState().setActiveDocument(b);
    expect(store.getState().activeId).toBe(b);
    store.getState().setActiveDocument(b);
    expect(store.getState().activeId).toBe(b);

    const state = store.getState();
    expect(state.documents[0].stateManager).toBe(managers[0]);
    expect(state.documents[1].stateManager).toBe(managers[1]);
    expect(managers[0].getContent()).toBe("a1");
    expect(managers[1].getContent()).toBe("b2");
  });

  test("closing inactive, active, and last documents updates activation and requests manager disposal", () => {
    const { store, managers } = makeStore();
    const a = store.getState().createDocument({ title: "a.js" });
    const b = store.getState().createDocument({ title: "b.js" });
    const c = store.getState().createDocument({ title: "c.js" });
    store.getState().setActiveDocument(b);

    expect(store.getState().closeDocument(a)).toBe(true);
    expect(store.getState().activeId).toBe(b);
    expect(managers[0].disposeRequested).toBe(true);
    expect(managers[0].disposed).toBe(false);

    expect(store.getState().closeDocument(b)).toBe(true);
    expect(store.getState().activeId).toBe(c);
    expect(managers[1].disposeRequested).toBe(true);
    expect(managers[1].disposed).toBe(false);

    expect(store.getState().closeDocument(c)).toBe(true);
    expect(managers[2].disposeRequested).toBe(true);
    expect(managers[2].disposed).toBe(false);
    expect(store.getState().documents).toEqual([]);
    expect(store.getState().activeId).toBeNull();

    expect(store.getState().closeDocument("missing")).toBe(false);
  });

  test("closing an active last document leaves the workspace empty", () => {
    const { store, managers } = makeStore();
    const id = store.getState().createDocument({
      title: "dirty.ts",
      content: "draft",
      saved: true,
    });
    managers[0].edit(" changed");

    expect(store.getState().closeDocument(id)).toBe(true);
    expect(store.getState().documents).toEqual([]);
    expect(store.getState().activeId).toBeNull();
    expect(managers[0].disposeRequested).toBe(true);
    expect(managers[0].disposed).toBe(false);
  });

  test("disposeAll requests cleanup for every manager and resets store state", () => {
    const { store, managers } = makeStore();
    store.getState().createDocument({ title: "a.js" });
    store.getState().createDocument({ title: "b.js" });

    store.getState().disposeAll();
    expect(managers.every((manager) => manager.disposeRequested)).toBe(true);
    expect(managers.every((manager) => !manager.disposed)).toBe(true);
    expect(store.getState().documents).toEqual([]);
    expect(store.getState().activeId).toBeNull();
    expect(store.getState().untitledCounter).toBe(0);
  });
});

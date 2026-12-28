import {
  WORKSPACE_SESSION_KEY,
  WORKSPACE_SESSION_VERSION,
  clearWorkspaceSession,
  parseWorkspaceSession,
  readWorkspaceSession,
  writeWorkspaceSession,
  type PersistedWorkspaceSession,
} from "../sessionStorage";

beforeEach(() => {
  clearWorkspaceSession();
  jest.restoreAllMocks();
});

describe("workspace session storage", () => {
  test("round-trips metadata with drafts, permissions and cursor/scroll state", () => {
    const session: PersistedWorkspaceSession = {
      version: WORKSPACE_SESSION_VERSION,
      activeId: "doc-2",
      untitledCounter: 3,
      documents: [
        {
          id: "doc-1",
          title: "main.ts",
          uri: "content://provider/doc/1",
          language: "typescript",
          isDirty: true,
          canWrite: false,
          hasDraft: true,
          cursorLine: 4,
          cursorColumn: 2,
          scrollX: 12.5,
          scrollY: 0,
        },
        {
          id: "doc-2",
          title: "notes.json",
          uri: null,
          language: "json",
          isDirty: false,
          canWrite: true,
          hasDraft: true,
        },
      ],
    };

    writeWorkspaceSession(session);
    expect(readWorkspaceSession()).toEqual(session);

    clearWorkspaceSession();
    expect(readWorkspaceSession()).toBeNull();
  });

  test("rejects malformed or incompatible payloads", () => {
    expect(parseWorkspaceSession(null)).toBeNull();
    expect(parseWorkspaceSession("{not json")).toBeNull();
    expect(parseWorkspaceSession(JSON.stringify({ version: 2, documents: [] }))).toBeNull();
    expect(parseWorkspaceSession(JSON.stringify({ version: 1, documents: "nope" }))).toBeNull();
  });

  test("filters invalid entries and normalizes unknown active ids", () => {
    const raw = JSON.stringify({
      version: 1,
      activeId: "missing",
      untitledCounter: -4,
      documents: [
        {
          id: "doc-1",
          title: "  main.ts  ",
          uri: "file:///notes/main.ts",
          language: "typescript",
          isDirty: true,
          canWrite: false,
          hasDraft: true,
          cursorLine: 3,
          cursorColumn: 0,
          scrollX: 4,
          scrollY: 9,
        },
        {
          id: "bad id!",
          title: "unsafe.ts",
          uri: null,
          language: "typescript",
          isDirty: false,
          hasDraft: false,
        },
        {
          id: "doc-1",
          title: "duplicate.ts",
          uri: null,
          language: "javascript",
          isDirty: false,
          hasDraft: false,
        },
        {
          id: "doc-2",
          title: "data.json",
          uri: null,
          language: "json",
          isDirty: "yes",
          cursorLine: -1,
          cursorColumn: 2,
        },
        {
          id: "doc-3",
          title: "   ",
          uri: null,
          language: "json",
          isDirty: false,
          hasDraft: false,
        },
        {
          id: "doc-4",
          title: "bad-language.txt",
          uri: null,
          language: "python",
          isDirty: false,
          hasDraft: false,
        },
        {
          id: "doc-5",
          title: "bad-uri.ts",
          uri: 42,
          language: "typescript",
          isDirty: false,
          hasDraft: false,
        },
      ],
    });

    expect(parseWorkspaceSession(raw)).toEqual({
      version: 1,
      activeId: null,
      untitledCounter: 0,
      documents: [
        {
          id: "doc-1",
          title: "main.ts",
          uri: "file:///notes/main.ts",
          language: "typescript",
          isDirty: true,
          canWrite: false,
          hasDraft: true,
          cursorLine: 3,
          cursorColumn: 0,
          scrollX: 4,
          scrollY: 9,
        },
        {
          id: "doc-2",
          title: "data.json",
          uri: null,
          language: "json",
          isDirty: false,
          canWrite: true,
          hasDraft: false,
        },
      ],
    });
  });

  test("bounds the number of restored documents", () => {
    const documents = Array.from({ length: 105 }, (_, index) => ({
      id: `doc-${index}`,
      title: `file-${index}.js`,
      uri: null,
      language: "javascript",
      isDirty: false,
      canWrite: true,
      hasDraft: false,
    }));
    const parsed = parseWorkspaceSession(
      JSON.stringify({ version: 1, activeId: "doc-104", untitledCounter: 0, documents }),
    );
    expect(parsed?.documents).toHaveLength(100);
    expect(parsed?.activeId).toBeNull();
  });

  test("survives storage driver failures and uses the configured key", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const set = jest.fn();
    const driver = {
      getString: jest.fn(() => {
        throw new Error("read failed");
      }),
      set,
      remove: jest.fn(() => {
        throw new Error("remove failed");
      }),
    };

    expect(readWorkspaceSession(driver)).toBeNull();
    writeWorkspaceSession(
      { version: 1, activeId: null, untitledCounter: 0, documents: [] },
      driver,
    );
    expect(set).toHaveBeenCalledWith(
      WORKSPACE_SESSION_KEY,
      JSON.stringify({ version: 1, activeId: null, untitledCounter: 0, documents: [] }),
    );
    expect(() => clearWorkspaceSession(driver)).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

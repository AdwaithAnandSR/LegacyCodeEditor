import {
  readRecoveryDraft,
  removeRecoveryDraft,
  writeRecoveryDraft,
} from "../recoveryStorage";

jest.mock("expo-file-system", () => {
  const state = {
    files: new Map<string, string>(),
    dirs: new Set<string>(),
    syncWriteCalls: 0,
  };

  const join = (parts: unknown[]) =>
    parts
      .map((part) =>
        typeof part === "string"
          ? part
          : part && typeof part === "object" && "uri" in part
            ? String((part as { uri: string }).uri)
            : String(part),
      )
      .map((part, index) =>
        index === 0 ? part.replace(/\/+$/, "") : part.replace(/^\/+|\/+$/g, ""),
      )
      .join("/");

  class MockFile {
    uri: string;

    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }

    get exists() {
      return state.files.has(this.uri);
    }

    async text() {
      const content = state.files.get(this.uri);
      if (content === undefined) throw new Error("File does not exist");
      return content;
    }

    write(content: string) {
      state.syncWriteCalls += 1;
      const parent = this.uri.slice(0, this.uri.lastIndexOf("/"));
      if (!state.dirs.has(parent)) {
        throw new Error("Parent directory does not exist");
      }
      state.files.set(this.uri, content);
    }

    delete() {
      state.files.delete(this.uri);
    }
  }

  class MockDirectory {
    uri: string;

    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }

    get exists() {
      return state.dirs.has(this.uri);
    }

    create() {
      state.dirs.add(this.uri);
    }
  }

  return {
    File: MockFile,
    Directory: MockDirectory,
    Paths: {
      document: "file:///app/documents/",
    },
    __state: state,
  };
});

jest.mock("expo-file-system/legacy", () => ({
  writeAsStringAsync: jest.fn(async (uri: string, content: string) => {
    const state = (
      jest.requireMock("expo-file-system") as {
        __state: { files: Map<string, string>; dirs: Set<string> };
      }
    ).__state;
    const parent = uri.slice(0, uri.lastIndexOf("/"));
    if (!state.dirs.has(parent)) {
      throw new Error("Parent directory does not exist");
    }
    state.files.set(uri, content);
  }),
}));

const fsState = (
  jest.requireMock("expo-file-system") as {
    __state: { files: Map<string, string>; dirs: Set<string>; syncWriteCalls: number };
  }
).__state;

beforeEach(() => {
  fsState.files.clear();
  fsState.dirs.clear();
  fsState.syncWriteCalls = 0;
});

describe("recovery draft storage", () => {
  test("writes inside the app recovery directory asynchronously and reads back content", async () => {
    await expect(readRecoveryDraft("doc-1")).resolves.toBeNull();

    await writeRecoveryDraft("doc-1", "const x = 1;");
    expect(fsState.files.get("file:///app/documents/recovery-drafts/doc-1.txt")).toBe(
      "const x = 1;",
    );
    expect(fsState.syncWriteCalls).toBe(0);
    await expect(readRecoveryDraft("doc-1")).resolves.toBe("const x = 1;");

    await writeRecoveryDraft("doc-1", "");
    await expect(readRecoveryDraft("doc-1")).resolves.toBe("");
  });

  test("removes existing drafts and ignores missing ones", async () => {
    await writeRecoveryDraft("doc-2", "draft");
    removeRecoveryDraft("doc-2");
    await expect(readRecoveryDraft("doc-2")).resolves.toBeNull();

    expect(() => removeRecoveryDraft("never-existed")).not.toThrow();
  });
});

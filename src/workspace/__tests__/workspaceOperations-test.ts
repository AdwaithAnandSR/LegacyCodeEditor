import * as DocumentPicker from "expo-document-picker";

import {
  copyWorkspaceEntry,
  createWorkspaceDirectory,
  createWorkspaceFile,
  deleteWorkspaceEntry,
  insertWorkspaceFiles,
  isWorkspaceUriWithin,
  moveWorkspaceEntry,
  pickWorkspaceFiles,
  renameWorkspaceEntry,
  uniqueWorkspaceEntryName,
  validateEntryName,
} from "../workspaceFiles";

jest.mock("expo-file-system", () => {
  const FileMode = {
    ReadOnly: "read",
    Truncate: "truncate",
  } as const;

  const state = {
    dirs: new Map<string, Set<string>>(),
    files: new Map<string, { bytes: Uint8Array; type: string }>(),
    parents: new Map<string, string>(),
  };

  const normalize = (uri: string) => uri.replace(/\/+$/, "");
  const join = (parts: (string | { uri: string })[]) =>
    normalize(
      parts
        .map((part) => (typeof part === "string" ? part : part.uri))
        .filter((part) => part.length > 0)
        .join("/"),
    );

  const removePath = (uri: string) => {
    const normalized = normalize(uri);
    const children = state.dirs.get(normalized);
    if (children) {
      for (const name of Array.from(children)) {
        removePath(`${normalized}/${name}`);
      }
      state.dirs.delete(normalized);
    } else {
      state.files.delete(normalized);
    }
    const parent = state.parents.get(normalized);
    if (parent) {
      const parentChildren = state.dirs.get(parent);
      const name = normalized.slice(parent.length + 1);
      parentChildren?.delete(name);
      state.parents.delete(normalized);
    }
  };

  class MockFileHandle {
    private offset = 0;
    private closed = false;
    private readonly handleUri: string;
    private readonly handleMode: "read" | "write";

    constructor(handleUri: string, handleMode: "read" | "write") {
      this.handleUri = handleUri;
      this.handleMode = handleMode;
    }

    readBytes(length: number): Uint8Array {
      if (this.closed) throw new Error("Handle is closed");
      if (this.handleMode !== "read") throw new Error("Handle is not readable");
      const file = state.files.get(this.handleUri);
      if (!file) throw new Error(`File not found: ${this.handleUri}`);
      const chunk = file.bytes.slice(this.offset, this.offset + length);
      this.offset += chunk.length;
      return chunk;
    }

    writeBytes(bytes: Uint8Array): void {
      if (this.closed) throw new Error("Handle is closed");
      if (this.handleMode !== "write") throw new Error("Handle is not writable");
      const file = state.files.get(this.handleUri);
      if (!file) throw new Error(`File not found: ${this.handleUri}`);
      const next = new Uint8Array(this.offset + bytes.length);
      next.set(file.bytes.subarray(0, this.offset), 0);
      next.set(bytes, this.offset);
      this.offset += bytes.length;
      file.bytes = next;
    }

    close(): void {
      this.closed = true;
    }
  }

  class MockFile {
    uri: string;

    constructor(...parts: (string | { uri: string })[]) {
      this.uri = join(parts);
    }

    get type(): string {
      return state.files.get(this.uri)?.type ?? "";
    }

    open(mode: (typeof FileMode)[keyof typeof FileMode]): MockFileHandle {
      const file = state.files.get(this.uri);
      if (!file) throw new Error(`File not found: ${this.uri}`);
      if (mode === FileMode.Truncate) {
        file.bytes = new Uint8Array();
        return new MockFileHandle(this.uri, "write");
      }
      return new MockFileHandle(this.uri, "read");
    }

    delete(): void {
      if (!state.files.has(this.uri)) {
        throw new Error(`File not found: ${this.uri}`);
      }
      removePath(this.uri);
    }
  }

  class MockDirectory {
    uri: string;

    constructor(...parts: (string | { uri: string })[]) {
      this.uri = join(parts);
    }

    get exists(): boolean {
      return state.dirs.has(this.uri);
    }

    list(): (MockDirectory | MockFile)[] {
      const children = state.dirs.get(this.uri);
      if (!children) throw new Error(`Directory not found: ${this.uri}`);
      return Array.from(children).map((name) => {
        const child = `${this.uri}/${name}`;
        return state.dirs.has(child)
          ? new MockDirectory(child)
          : new MockFile(child);
      });
    }

    createFile(name: string, mimeType: string | null): MockFile {
      if (!state.dirs.has(this.uri)) {
        throw new Error(`Directory not found: ${this.uri}`);
      }
      if (name.includes("/") || name.includes("\\") || name === "." || name === "..") {
        throw new Error(`child name must be a single path segment: ${name}`);
      }
      const child = `${this.uri}/${name}`;
      if (state.dirs.has(child) || state.files.has(child)) {
        throw new Error(`Already exists: ${child}`);
      }
      state.files.set(child, {
        bytes: new Uint8Array(),
        type: mimeType ?? "application/octet-stream",
      });
      state.parents.set(child, this.uri);
      state.dirs.get(this.uri)!.add(name);
      return new MockFile(child);
    }

    createDirectory(name: string): MockDirectory {
      if (!state.dirs.has(this.uri)) {
        throw new Error(`Directory not found: ${this.uri}`);
      }
      const child = `${this.uri}/${name}`;
      if (state.dirs.has(child) || state.files.has(child)) {
        throw new Error(`Already exists: ${child}`);
      }
      state.dirs.set(child, new Set());
      state.parents.set(child, this.uri);
      state.dirs.get(this.uri)!.add(name);
      return new MockDirectory(child);
    }

    delete(): void {
      if (!state.dirs.has(this.uri)) {
        throw new Error(`Directory not found: ${this.uri}`);
      }
      removePath(this.uri);
    }
  }

  return {
    Directory: MockDirectory,
    File: MockFile,
    FileMode,
    __state: state,
    __helpers: {
      addDirectory(uri: string) {
        state.dirs.set(normalize(uri), new Set());
      },
      addFile(uri: string, content: string, type = "text/plain") {
        const normalized = normalize(uri);
        state.files.set(normalized, {
          bytes: new TextEncoder().encode(content),
          type,
        });
        const separator = normalized.lastIndexOf("/");
        const parent = normalized.slice(0, separator);
        const name = normalized.slice(separator + 1);
        if (state.dirs.has(parent)) {
          state.dirs.get(parent)!.add(name);
          state.parents.set(normalized, parent);
        }
      },
      addChildDirectory(parentUri: string, name: string) {
        const normalized = normalize(parentUri);
        const child = `${normalized}/${name}`;
        state.dirs.set(child, new Set());
        state.parents.set(child, normalized);
        state.dirs.get(normalized)?.add(name);
      },
      readText(uri: string): string {
        const file = state.files.get(normalize(uri));
        if (!file) throw new Error(`File not found: ${uri}`);
        return new TextDecoder().decode(file.bytes);
      },
      hasDirectory(uri: string): boolean {
        return state.dirs.has(normalize(uri));
      },
      hasFile(uri: string): boolean {
        return state.files.has(normalize(uri));
      },
      reset() {
        state.dirs.clear();
        state.files.clear();
        state.parents.clear();
      },
    },
  };
});

jest.mock("expo-document-picker", () => ({
  getDocumentAsync: jest.fn(),
}));

const fsMock = jest.requireMock("expo-file-system") as {
  __helpers: {
    addDirectory(uri: string): void;
    addFile(uri: string, content: string, type?: string): void;
    addChildDirectory(parentUri: string, name: string): void;
    readText(uri: string): string;
    hasDirectory(uri: string): boolean;
    hasFile(uri: string): boolean;
    reset(): void;
  };
};
const pickerMock = DocumentPicker as jest.Mocked<typeof DocumentPicker>;

const ROOT = "file:///workspace";
const SRC = `${ROOT}/src`;
const DEST = `${ROOT}/dest`;

beforeEach(() => {
  fsMock.__helpers.reset();
  jest.clearAllMocks();
  fsMock.__helpers.addDirectory(ROOT);
  fsMock.__helpers.addDirectory(SRC);
  fsMock.__helpers.addDirectory(DEST);
});

describe("workspace name helpers", () => {
  test("validates entry names", () => {
    expect(validateEntryName("  notes.md  ")).toBe("notes.md");
    expect(() => validateEntryName("   ")).toThrow("Name cannot be empty.");
    expect(() => validateEntryName(".")).toThrow("not allowed");
    expect(() => validateEntryName("..")).toThrow("not allowed");
    expect(() => validateEntryName("a/b")).toThrow("slashes");
    expect(() => validateEntryName("a\\b")).toThrow("slashes");
    expect(() => validateEntryName("a\u0000b")).toThrow("invalid characters");
  });

  test("generates unique file and folder names", () => {
    expect(uniqueWorkspaceEntryName(["README.md"], "notes.md", false)).toBe(
      "notes.md",
    );
    expect(uniqueWorkspaceEntryName(["notes.md"], "notes.md", false)).toBe(
      "notes (1).md",
    );
    expect(
      uniqueWorkspaceEntryName(["NOTES.MD", "notes (1).md"], "notes.md", false),
    ).toBe("notes (2).md");
    expect(uniqueWorkspaceEntryName(["src"], "src", true)).toBe("src (1)");
    expect(uniqueWorkspaceEntryName(["archive.tar.gz"], "archive.tar.gz", false)).toBe(
      "archive.tar (1).gz",
    );
  });

  test("detects SAF child URIs encoded with %2F", () => {
    const folder =
      "content://authority/tree/primary%3AProject/document/primary%3AProject%2Fsrc";
    expect(isWorkspaceUriWithin(folder, folder)).toBe(true);
    expect(
      isWorkspaceUriWithin(
        "content://authority/tree/primary%3AProject/document/primary%3AProject%2Fsrc%2Fmain.ts",
        folder,
      ),
    ).toBe(true);
    expect(
      isWorkspaceUriWithin(
        "content://authority/tree/primary%3AProject/document/primary%3AProject%2Fsrc2%2Fmain.ts",
        folder,
      ),
    ).toBe(false);
  });
});

describe("workspace entry operations", () => {
  test("creates empty files and folders and rejects duplicate names", async () => {
    const file = await createWorkspaceFile(SRC, "notes.md");

    expect(file).toEqual({
      uri: `${SRC}/notes.md`,
      name: "notes.md",
      uriMap: {},
    });
    expect(fsMock.__helpers.hasFile(`${SRC}/notes.md`)).toBe(true);
    expect(fsMock.__helpers.readText(`${SRC}/notes.md`)).toBe("");

    const folder = await createWorkspaceDirectory(SRC, "new-folder");
    expect(folder).toEqual({
      uri: `${SRC}/new-folder`,
      name: "new-folder",
      uriMap: {},
    });
    expect(fsMock.__helpers.hasDirectory(`${SRC}/new-folder`)).toBe(true);

    await expect(createWorkspaceFile(SRC, "notes.md")).rejects.toThrow(
      'Could not create "notes.md": An item named "notes.md" already exists in this folder.',
    );
  });

  test("copies a file with a new name and preserves its content", async () => {
    fsMock.__helpers.addFile(`${SRC}/main.ts`, "const value = 1;", "text/typescript");

    const result = await copyWorkspaceEntry(
      { uri: `${SRC}/main.ts`, name: "main.ts", isDirectory: false },
      DEST,
      "copy.ts",
    );

    expect(result).toEqual({
      uri: `${DEST}/copy.ts`,
      name: "copy.ts",
      uriMap: { [`${SRC}/main.ts`]: `${DEST}/copy.ts` },
    });
    expect(fsMock.__helpers.readText(`${DEST}/copy.ts`)).toBe("const value = 1;");
    expect(fsMock.__helpers.hasFile(`${SRC}/main.ts`)).toBe(true);
  });

  test("copies a folder recursively and maps all child URIs", async () => {
    fsMock.__helpers.addFile(`${SRC}/index.ts`, "index");
    fsMock.__helpers.addChildDirectory(SRC, "nested");
    fsMock.__helpers.addFile(`${SRC}/nested/util.ts`, "util");

    const result = await copyWorkspaceEntry(
      { uri: SRC, name: "src", isDirectory: true },
      DEST,
      "src-copy",
    );

    expect(result.uri).toBe(`${DEST}/src-copy`);
    expect(result.uriMap).toEqual({
      [SRC]: `${DEST}/src-copy`,
      [`${SRC}/index.ts`]: `${DEST}/src-copy/index.ts`,
      [`${SRC}/nested`]: `${DEST}/src-copy/nested`,
      [`${SRC}/nested/util.ts`]: `${DEST}/src-copy/nested/util.ts`,
    });
    expect(fsMock.__helpers.readText(`${DEST}/src-copy/index.ts`)).toBe("index");
    expect(fsMock.__helpers.readText(`${DEST}/src-copy/nested/util.ts`)).toBe(
      "util",
    );
  });

  test("rejects copying when the destination name is already taken", async () => {
    fsMock.__helpers.addFile(`${SRC}/main.ts`, "source");
    fsMock.__helpers.addFile(`${DEST}/main.ts`, "existing");

    await expect(
      copyWorkspaceEntry(
        { uri: `${SRC}/main.ts`, name: "main.ts", isDirectory: false },
        DEST,
        "main.ts",
      ),
    ).rejects.toThrow('An item named "main.ts" already exists in this folder.');
    expect(fsMock.__helpers.readText(`${DEST}/main.ts`)).toBe("existing");
  });

  test("moves a file by copying it and deleting the source", async () => {
    fsMock.__helpers.addFile(`${SRC}/main.ts`, "source");

    const result = await moveWorkspaceEntry(
      { uri: `${SRC}/main.ts`, name: "main.ts", isDirectory: false },
      DEST,
      "main.ts",
    );

    expect(result.uri).toBe(`${DEST}/main.ts`);
    expect(fsMock.__helpers.hasFile(`${SRC}/main.ts`)).toBe(false);
    expect(fsMock.__helpers.readText(`${DEST}/main.ts`)).toBe("source");
  });

  test("renames a file in place and deletes the old path", async () => {
    fsMock.__helpers.addFile(`${SRC}/main.ts`, "source");

    const result = await renameWorkspaceEntry(
      { uri: `${SRC}/main.ts`, name: "main.ts", isDirectory: false },
      SRC,
      "renamed.ts",
    );

    expect(result.name).toBe("renamed.ts");
    expect(result.uri).toBe(`${SRC}/renamed.ts`);
    expect(fsMock.__helpers.hasFile(`${SRC}/main.ts`)).toBe(false);
    expect(fsMock.__helpers.readText(`${SRC}/renamed.ts`)).toBe("source");
  });

  test("deletes files and folders recursively", async () => {
    fsMock.__helpers.addFile(`${SRC}/main.ts`, "source");
    fsMock.__helpers.addChildDirectory(SRC, "nested");
    fsMock.__helpers.addFile(`${SRC}/nested/util.ts`, "util");

    await deleteWorkspaceEntry(`${SRC}/nested`, true, "folder");
    expect(fsMock.__helpers.hasDirectory(`${SRC}/nested`)).toBe(false);
    expect(fsMock.__helpers.hasDirectory(`${SRC}`)).toBe(true);

    await deleteWorkspaceEntry(`${SRC}/main.ts`, false, "file");
    expect(fsMock.__helpers.hasFile(`${SRC}/main.ts`)).toBe(false);
  });

  test("wraps deletion failures", async () => {
    await expect(
      deleteWorkspaceEntry(`${SRC}/missing.ts`, false, "file"),
    ).rejects.toThrow('Could not delete file: File not found:');
  });
});

describe("picking and inserting files", () => {
  test("picks multiple files and returns sanitized names", async () => {
    pickerMock.getDocumentAsync.mockResolvedValue({
      canceled: false,
      assets: [
        {
          uri: "content://picker/notes.md",
          name: "notes.md",
          mimeType: "text/markdown",
          lastModified: 1,
        },
        {
          uri: "content://picker/photo",
          name: "photo.jpg",
          mimeType: "image/jpeg",
          lastModified: 1,
        },
      ],
    });

    await expect(pickWorkspaceFiles()).resolves.toEqual([
      {
        uri: "content://picker/notes.md",
        name: "notes.md",
        mimeType: "text/markdown",
      },
      {
        uri: "content://picker/photo",
        name: "photo.jpg",
        mimeType: "image/jpeg",
      },
    ]);
    expect(pickerMock.getDocumentAsync).toHaveBeenCalledWith({
      type: "*/*",
      copyToCacheDirectory: false,
      multiple: true,
    });
  });

  test("returns an empty list when picking is canceled", async () => {
    pickerMock.getDocumentAsync.mockResolvedValue({ canceled: true, assets: null });
    await expect(pickWorkspaceFiles()).resolves.toEqual([]);
  });

  test("inserts picked files with collision-safe unique names", async () => {
    fsMock.__helpers.addFile(`${SRC}/notes.md`, "existing notes");
    pickerMock.getDocumentAsync.mockResolvedValue({
      canceled: false,
      assets: [
        {
          uri: `${ROOT}/picked/notes.md`,
          name: "notes.md",
          mimeType: "text/markdown",
          lastModified: 1,
        },
        {
          uri: `${ROOT}/picked/notes.md`,
          name: "notes.md",
          mimeType: "text/markdown",
          lastModified: 1,
        },
      ],
    });
    fsMock.__helpers.addFile(`${ROOT}/picked/notes.md`, "new notes");

    const picked = await pickWorkspaceFiles();
    const inserted = await insertWorkspaceFiles(SRC, picked);

    expect(inserted.map((item) => item.name)).toEqual([
      "notes (1).md",
      "notes (2).md",
    ]);
    expect(inserted.map((item) => item.uri)).toEqual([
      `${SRC}/notes (1).md`,
      `${SRC}/notes (2).md`,
    ]);
    expect(fsMock.__helpers.readText(`${SRC}/notes (1).md`)).toBe("new notes");
    expect(fsMock.__helpers.readText(`${SRC}/notes (2).md`)).toBe("new notes");
  });

  test("returns no results when there is nothing to insert", async () => {
    await expect(insertWorkspaceFiles(SRC, [])).resolves.toEqual([]);
  });
});

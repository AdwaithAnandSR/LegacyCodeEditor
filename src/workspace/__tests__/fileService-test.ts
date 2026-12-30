import * as DocumentPicker from "expo-document-picker";
import * as Sharing from "expo-sharing";

import * as DocumentAccess from "../documentAccess";
import {
  MAX_OPEN_FILE_BYTES,
  exportTextDocument,
  formatFileSize,
  getErrorMessage,
  pickTextDocument,
  readTextDocumentContent,
  saveTextDocumentAs,
  saveTextDocumentToDirectory,
  utf8ByteLength,
  validateTextContent,
  writeTextToUri,
} from "../fileService";

jest.mock("expo-document-picker", () => ({
  getDocumentAsync: jest.fn(),
}));

jest.mock("expo-file-system", () => {
  const state: {
    files: Map<string, string>;
    dirs: Set<string>;
    directories: Map<string, Set<string>>;
    failWriteUris: Set<string>;
    sizeOverrides: Map<string, number>;
    textCalls: number;
    handleWriteCalls: number;
  } = {
    files: new Map(),
    dirs: new Set(),
    directories: new Map(),
    failWriteUris: new Set(),
    sizeOverrides: new Map(),
    textCalls: 0,
    handleWriteCalls: 0,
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
      .map((part, index) => (index === 0 ? part.replace(/\/+$/, "") : part.replace(/^\/+|\/+$/g, "")))
      .join("/");

  class MockFile {
    uri: string;

    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }

    get size() {
      const override = state.sizeOverrides.get(this.uri);
      if (override !== undefined) return override;
      const content = state.files.get(this.uri);
      return content === undefined ? 0 : new TextEncoder().encode(content).length;
    }

    async text() {
      state.textCalls += 1;
      const content = state.files.get(this.uri);
      if (content === undefined) throw new Error("File does not exist");
      return content;
    }

    write(content: string) {
      if (state.failWriteUris.has(this.uri)) {
        throw new Error("Permission denied");
      }
      const existing = state.files.get(this.uri);
      // Emulate Android SAF output streams opened with mode "w": shorter writes
      // overwrite from the start without truncating stale trailing bytes.
      if (
        existing !== undefined &&
        this.uri.startsWith("content://") &&
        content.length < existing.length
      ) {
        state.files.set(this.uri, content + existing.slice(content.length));
        return;
      }
      state.files.set(this.uri, content);
    }

    open(mode: string) {
      const uri = this.uri;
      if (state.failWriteUris.has(uri)) {
        throw new Error("Permission denied");
      }
      if (mode === "wt") {
        state.files.delete(uri);
      }
      let offset = 0;
      return {
        writeBytes(bytes: Uint8Array) {
          state.handleWriteCalls += 1;
          if (state.failWriteUris.has(uri)) {
            throw new Error("Permission denied");
          }
          const content = new TextDecoder().decode(bytes);
          const existing = state.files.get(uri) ?? "";
          state.files.set(
            uri,
            existing.slice(0, offset) + content + existing.slice(offset + content.length),
          );
          offset += content.length;
        },
        close() {},
      };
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
      if (!state.directories.has(this.uri)) {
        state.directories.set(this.uri, new Set());
      }
    }

    list() {
      const names = state.directories.get(this.uri);
      if (!names) return [];
      return Array.from(names).map((name) => {
        const entryUri = `${this.uri.replace(/\/+$/, "")}/${name}`;
        if (state.files.has(entryUri)) return new MockFile(entryUri);
        return Object.assign(new MockFile(entryUri), { isDirectory: true });
      });
    }

    createFile(name: string) {
      const entryUri = `${this.uri.replace(/\/+$/, "")}/${name}`;
      if (!state.directories.has(this.uri)) {
        state.directories.set(this.uri, new Set());
      }
      state.directories.get(this.uri)!.add(name);
      state.files.set(entryUri, "");
      return new MockFile(entryUri);
    }

    createDirectory(name: string) {
      const entryUri = `${this.uri.replace(/\/+$/, "")}/${name}`;
      state.dirs.add(entryUri);
      if (!state.directories.has(this.uri)) {
        state.directories.set(this.uri, new Set());
      }
      state.directories.get(this.uri)!.add(name);
      return new MockDirectory(entryUri);
    }
  }

  return {
    File: MockFile,
    FileMode: {
      Truncate: "wt",
    },
    Directory: MockDirectory,
    Paths: {
      document: "file:///app/documents/",
      cache: "file:///app/cache/",
    },
    __state: state,
  };
});

jest.mock("expo-file-system/legacy", () => ({
  writeAsStringAsync: jest.fn(async (uri: string, contents: string) => {
    const state = (
      jest.requireMock("expo-file-system") as {
        __state: {
          files: Map<string, string>;
          failWriteUris: Set<string>;
        };
      }
    ).__state;
    if (state.failWriteUris.has(uri)) {
      throw new Error("Permission denied");
    }
    const existing = state.files.get(uri);
    if (
      existing !== undefined &&
      uri.startsWith("content://") &&
      contents.length < existing.length
    ) {
      state.files.set(uri, contents + existing.slice(contents.length));
      return;
    }
    state.files.set(uri, contents);
  }),
}));

jest.mock("expo-sharing", () => ({
  isAvailableAsync: jest.fn(),
  shareAsync: jest.fn(),
}));

jest.mock("../documentAccess", () => ({
  persistDocumentUriAccess: jest.fn(),
  getDocumentUriAccess: jest.fn(),
  releaseDocumentUriAccess: jest.fn(),
  resolveDocumentCanWrite: (
    uri: string,
    access: { canWrite?: boolean } | null | undefined,
  ) => !uri.startsWith("content://") || access?.canWrite === true,
}));

const mockPicker = DocumentPicker as jest.Mocked<typeof DocumentPicker>;
const mockSharing = Sharing as jest.Mocked<typeof Sharing>;
const mockDocumentAccess = DocumentAccess as jest.Mocked<typeof DocumentAccess>;
const fsState = (
  jest.requireMock("expo-file-system") as {
    __state: {
      files: Map<string, string>;
      dirs: Set<string>;
      directories: Map<string, Set<string>>;
      failWriteUris: Set<string>;
      sizeOverrides: Map<string, number>;
      textCalls: number;
      handleWriteCalls: number;
    };
  }
).__state;
const mockLegacyFs = jest.requireMock("expo-file-system/legacy") as {
  writeAsStringAsync: jest.Mock;
};

beforeEach(() => {
  jest.clearAllMocks();
  fsState.files.clear();
  fsState.dirs.clear();
  fsState.directories.clear();
  fsState.failWriteUris.clear();
  fsState.sizeOverrides.clear();
  fsState.textCalls = 0;
  fsState.handleWriteCalls = 0;
  mockSharing.isAvailableAsync.mockResolvedValue(true);
  mockSharing.shareAsync.mockResolvedValue();
  mockDocumentAccess.persistDocumentUriAccess.mockReturnValue({
    canRead: true,
    canWrite: true,
  });
});

describe("fileService helpers", () => {
  test("computes UTF-8 bytes, sizes and messages", () => {
    expect(utf8ByteLength("abc")).toBe(3);
    expect(utf8ByteLength("hé")).toBe(3);
    expect(utf8ByteLength("😀")).toBe(4);
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(1536)).toBe("1.5 KB");
    expect(formatFileSize(2 * 1024 * 1024)).toBe("2.0 MB");
    expect(getErrorMessage(new Error("boom"), "fallback")).toBe("boom");
    expect(getErrorMessage("", "fallback")).toBe("fallback");
    expect(getErrorMessage({}, "fallback")).toBe("fallback");
  });

  test("rejects NUL bytes as likely binary content", () => {
    expect(() => validateTextContent("hello\u0000world")).toThrow(
      expect.objectContaining({ code: "binary-file" }),
    );
    expect(() => validateTextContent("plain 😀 text")).not.toThrow();
  });
});

describe("pickTextDocument", () => {
  test("returns null and requests all files without copying to cache when canceled", async () => {
    mockPicker.getDocumentAsync.mockResolvedValueOnce({ canceled: true, assets: null });

    await expect(pickTextDocument()).resolves.toBeNull();
    expect(mockPicker.getDocumentAsync).toHaveBeenCalledWith({
      type: "*/*",
      copyToCacheDirectory: false,
      multiple: false,
    });
  });

  test("reads picked text and reports UTF-8 size", async () => {
    const content = "const greeting = \"hé😀\";\n";
    fsState.files.set("content://provider/doc/1", content);
    mockPicker.getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [
        {
          name: "../src/main.ts",
          uri: "content://provider/doc/1",
          size: 1,
          mimeType: "text/plain",
          lastModified: 0,
        },
      ],
    });

    const picked = await pickTextDocument();
    expect(picked).toEqual({
      uri: "content://provider/doc/1",
      name: "main.ts",
      content,
      size: utf8ByteLength(content),
      canWrite: true,
    });
    expect(mockDocumentAccess.persistDocumentUriAccess).toHaveBeenCalledWith(
      "content://provider/doc/1",
    );
  });

  test("marks documents from read-only Android providers", async () => {
    fsState.files.set("content://provider/doc/readonly", "hello");
    mockDocumentAccess.persistDocumentUriAccess.mockReturnValueOnce({
      canRead: true,
      canWrite: false,
    });
    mockPicker.getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [
        {
          name: "readonly.txt",
          uri: "content://provider/doc/readonly",
          lastModified: 0,
        },
      ],
    });

    await expect(pickTextDocument()).resolves.toMatchObject({
      name: "readonly.txt",
      content: "hello",
      canWrite: false,
    });
  });

  test("treats content URIs without persisted access as read-only", async () => {
    fsState.files.set("content://provider/doc/temp", "hello");
    mockDocumentAccess.persistDocumentUriAccess.mockReturnValueOnce(null);
    mockPicker.getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [
        {
          name: "temp.txt",
          uri: "content://provider/doc/temp",
          lastModified: 0,
        },
      ],
    });

    await expect(pickTextDocument()).resolves.toMatchObject({
      name: "temp.txt",
      content: "hello",
      canWrite: false,
    });
  });

  test("keeps local file URIs writable without a content-provider grant", async () => {
    fsState.files.set("file:///local/notes.ts", "local");
    mockDocumentAccess.persistDocumentUriAccess.mockReturnValueOnce(null);
    mockPicker.getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [
        {
          name: "notes.ts",
          uri: "file:///local/notes.ts",
          lastModified: 0,
        },
      ],
    });

    await expect(pickTextDocument()).resolves.toMatchObject({
      name: "notes.ts",
      content: "local",
      canWrite: true,
    });
  });

  test("rejects files over the size limit before reading", async () => {
    mockPicker.getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [
        {
          name: "huge.txt",
          uri: "content://provider/doc/huge",
          size: MAX_OPEN_FILE_BYTES + 1,
          lastModified: 0,
        },
      ],
    });

    await expect(pickTextDocument()).rejects.toMatchObject({ code: "too-large" });
    expect(mockDocumentAccess.persistDocumentUriAccess).not.toHaveBeenCalled();
  });

  test("wraps read failures with the file name", async () => {
    mockPicker.getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [{ name: "missing.txt", uri: "content://provider/missing", lastModified: 0 }],
    });

    await expect(pickTextDocument()).rejects.toMatchObject({
      code: "read-failed",
      message: expect.stringContaining("missing.txt"),
    });
  });

  test("does not persist URI permissions when reading fails", async () => {
    fsState.sizeOverrides.set("content://provider/huge", MAX_OPEN_FILE_BYTES + 1);
    mockPicker.getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [
        { name: "huge.txt", uri: "content://provider/huge", lastModified: 0 },
      ],
    });

    await expect(pickTextDocument()).rejects.toMatchObject({ code: "too-large" });
    expect(mockDocumentAccess.persistDocumentUriAccess).not.toHaveBeenCalled();
    expect(fsState.textCalls).toBe(0);
  });

  test("rejects binary files after reading", async () => {
    fsState.files.set("content://provider/binary", "abc\u0000def");
    mockPicker.getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [{ name: "binary.bin", uri: "content://provider/binary", lastModified: 0 }],
    });

    await expect(pickTextDocument()).rejects.toMatchObject({ code: "binary-file" });
  });

  test("surfaces picker errors", async () => {
    mockPicker.getDocumentAsync.mockRejectedValueOnce(new Error("picker unavailable"));

    await expect(pickTextDocument()).rejects.toMatchObject({
      code: "pick-failed",
      message: expect.stringContaining("picker unavailable"),
    });
  });
});

describe("readTextDocumentContent", () => {
  test("reads existing URIs and reports missing or binary files", async () => {
    fsState.files.set("content://provider/doc/1", "const x = 1;");
    await expect(
      readTextDocumentContent("content://provider/doc/1", "main.ts"),
    ).resolves.toEqual({ content: "const x = 1;", size: 12 });

    await expect(
      readTextDocumentContent("content://provider/doc/missing", "gone.ts"),
    ).rejects.toMatchObject({
      code: "read-failed",
      message: expect.stringContaining("gone.ts"),
    });

    fsState.files.set("content://provider/doc/binary", "a\u0000b");
    await expect(
      readTextDocumentContent("content://provider/doc/binary", "binary.bin"),
    ).rejects.toMatchObject({ code: "binary-file" });
  });

  test("rejects oversized files from metadata before decoding their text", async () => {
    const uri = "content://provider/doc/huge";
    fsState.files.set(uri, "small placeholder");
    fsState.sizeOverrides.set(uri, MAX_OPEN_FILE_BYTES + 1);

    await expect(readTextDocumentContent(uri, "huge.txt")).rejects.toMatchObject({
      code: "too-large",
    });
    expect(fsState.textCalls).toBe(0);
  });
});

describe("saving and exporting files", () => {
  test("writes to an existing URI asynchronously and maps write failures", async () => {
    fsState.files.set("content://provider/doc/1", "old");
    await writeTextToUri("content://provider/doc/1", "new content");
    expect(fsState.files.get("content://provider/doc/1")).toBe("new content");
    expect(mockLegacyFs.writeAsStringAsync).toHaveBeenCalledWith(
      "content://provider/doc/1",
      "new content",
      { encoding: "utf8" },
    );
    expect(fsState.handleWriteCalls).toBe(0);

    fsState.failWriteUris.add("content://provider/readonly");
    await expect(
      writeTextToUri("content://provider/readonly", "data"),
    ).rejects.toMatchObject({
      code: "write-failed",
      message: expect.stringContaining("Permission denied"),
    });
  });

  test("truncates stale trailing content when overwriting a SAF URI with shorter text", async () => {
    const uri = "content://provider/doc/settings.tsx";
    fsState.files.set(
      uri,
      'const title = "Settings";\n});\n  fontWeight: "600",\n  },\n  footer: { color: "#6F6F6F" },\n',
    );

    const next = 'const title = "Settings";\n';
    await writeTextToUri(uri, next);

    expect(fsState.files.get(uri)).toBe(next);
  });

  test("sends Unicode content through the async UTF-8 writer", async () => {
    const uri = "content://provider/doc/unicode.txt";
    fsState.files.set(uri, "old content that is much longer");
    const content = 'const greeting = "hé😀";\n';

    await writeTextToUri(uri, content);

    expect(fsState.files.get(uri)).toBe(content);
    expect(mockLegacyFs.writeAsStringAsync).toHaveBeenCalledWith(uri, content, {
      encoding: "utf8",
    });
  });

  test("saves a sanitized document in the app documents folder", async () => {
    const saved = await saveTextDocumentAs("../notes", "const x = 1;", "typescript");

    expect(saved.name).toBe("notes.ts");
    expect(saved.uri).toBe("file:///app/documents/documents/notes.ts");
    expect(saved.size).toBe(12);
    expect(fsState.dirs.has("file:///app/documents/documents")).toBe(true);
    expect(fsState.files.get(saved.uri)).toBe("const x = 1;");

    const second = await saveTextDocumentAs("format.json", "{}", "typescript");
    expect(second.name).toBe("format.json");
    expect(fsState.files.get(second.uri)).toBe("{}");
  });

  test("saves into a chosen directory and overwrites an existing file", async () => {
    const folderUri = "content://tree/primary%3ADownloads";
    fsState.dirs.add(folderUri);
    fsState.directories.set(folderUri, new Set());

    const saved = await saveTextDocumentToDirectory(
      folderUri,
      "../notes",
      "const x = 1;",
      "typescript",
    );

    expect(saved).toEqual({
      uri: `${folderUri}/notes.ts`,
      name: "notes.ts",
      size: 12,
    });
    expect(fsState.files.get(saved.uri)).toBe("const x = 1;");

    const overwritten = await saveTextDocumentToDirectory(
      folderUri,
      "notes.ts",
      "next",
      "typescript",
    );
    expect(overwritten).toEqual({
      uri: `${folderUri}/notes.ts`,
      name: "notes.ts",
      size: 4,
    });
    expect(fsState.files.get(overwritten.uri)).toBe("next");
  });

  test("reports a missing chosen save directory", async () => {
    await expect(
      saveTextDocumentToDirectory(
        "content://tree/missing",
        "notes.ts",
        "data",
        "typescript",
      ),
    ).rejects.toMatchObject({
      code: "write-failed",
      message: expect.stringContaining("no longer available"),
    });
  });

  test("exports a cache copy and opens the share sheet", async () => {
    const uri = await exportTextDocument("data.json", "{\"ok\":true}", "json");

    expect(uri).toBe("file:///app/cache/exports/data.json");
    expect(fsState.files.get(uri)).toBe("{\"ok\":true}");
    expect(mockSharing.shareAsync).toHaveBeenCalledWith(uri, {
      mimeType: "application/json",
      dialogTitle: "Export data.json",
    });
  });

  test("reports unavailable sharing and share errors", async () => {
    mockSharing.isAvailableAsync.mockResolvedValueOnce(false);
    await expect(exportTextDocument("a.ts", "x", "typescript")).rejects.toMatchObject({
      code: "share-unavailable",
    });

    mockSharing.shareAsync.mockRejectedValueOnce(new Error("sheet failed"));
    await expect(exportTextDocument("a.ts", "x", "typescript")).rejects.toMatchObject({
      code: "share-failed",
      message: expect.stringContaining("sheet failed"),
    });
  });
});

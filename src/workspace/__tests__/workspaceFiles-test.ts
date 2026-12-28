import {
  displayNameFromUri,
  isDirectoryPickerCancellation,
  isWorkspaceFolderAccessible,
  listWorkspaceDirectory,
  pickWorkspaceFolder,
  sortWorkspaceEntries,
  type WorkspaceEntry,
} from "../workspaceFiles";

jest.mock("expo-file-system", () => {
  const state: {
    pickResult: string | null;
    pickError: unknown;
    entriesByDir: Map<string, { uri: string; kind: "file" | "directory" }[]>;
    existing: Set<string>;
    throwExistsFor: Set<string>;
    failList: Set<string>;
  } = {
    pickResult: null,
    pickError: null,
    entriesByDir: new Map(),
    existing: new Set(),
    throwExistsFor: new Set(),
    failList: new Set(),
  };

  class MockFile {
    uri: string;

    constructor(uri: string) {
      this.uri = uri;
    }
  }

  class MockDirectory {
    uri: string;

    constructor(uri: string) {
      this.uri = uri;
    }

    get exists() {
      if (state.throwExistsFor.has(this.uri)) {
        throw new Error("Permission denied");
      }
      return state.existing.has(this.uri);
    }

    list() {
      if (state.failList.has(this.uri)) {
        throw new Error("Permission denied");
      }
      return (state.entriesByDir.get(this.uri) ?? []).map((item) =>
        item.kind === "directory" ? new MockDirectory(item.uri) : new MockFile(item.uri),
      );
    }

    static async pickDirectoryAsync() {
      if (state.pickError) throw state.pickError;
      return new MockDirectory(state.pickResult ?? "");
    }
  }

  return { Directory: MockDirectory, File: MockFile, __state: state };
});

const fsState = (
  jest.requireMock("expo-file-system") as {
    __state: {
      pickResult: string | null;
      pickError: unknown;
      entriesByDir: Map<string, { uri: string; kind: "file" | "directory" }[]>;
      existing: Set<string>;
      throwExistsFor: Set<string>;
      failList: Set<string>;
    };
  }
).__state;

beforeEach(() => {
  fsState.pickResult = null;
  fsState.pickError = null;
  fsState.entriesByDir.clear();
  fsState.existing.clear();
  fsState.throwExistsFor.clear();
  fsState.failList.clear();
});

describe("displayNameFromUri", () => {
  test("extracts readable names from SAF, file, and encoded URIs", () => {
    expect(
      displayNameFromUri(
        "content://com.android.externalstorage.documents/tree/primary%3AProject%2Fsrc",
      ),
    ).toBe("src");
    expect(
      displayNameFromUri(
        "content://com.android.externalstorage.documents/document/primary%3AProject%2Fsrc%2Futils",
      ),
    ).toBe("utils");
    expect(
      displayNameFromUri(
        "content://com.android.externalstorage.documents/document/primary%3AProject",
      ),
    ).toBe("Project");
    expect(displayNameFromUri("content://authority/tree/primary%3AMy%20Project")).toBe(
      "My Project",
    );
    expect(displayNameFromUri("file:///storage/emulated/0/Project/src/")).toBe("src");
    expect(displayNameFromUri("file:///storage/My%20Project/")).toBe("My Project");
    expect(displayNameFromUri("file:///notes/100%zz.ts")).toBe("100%zz.ts");
  });

  test("strips query and fragment suffixes and falls back for empty paths", () => {
    expect(displayNameFromUri("file:///storage/notes.ts?download=1#top")).toBe("notes.ts");
    expect(displayNameFromUri("")).toBe("Folder");
    expect(displayNameFromUri("/")).toBe("Folder");
    expect(displayNameFromUri("content://authority/document/%20")).toBe("Folder");
  });
});

describe("sortWorkspaceEntries", () => {
  test("sorts folders first, then names case-insensitively and numerically", () => {
    const entries: WorkspaceEntry[] = [
      { uri: "file:///file10.ts", name: "file10.ts", isDirectory: false },
      { uri: "file:///src", name: "src", isDirectory: true },
      { uri: "file:///b.ts", name: "b.ts", isDirectory: false },
      { uri: "file:///Assets", name: "Assets", isDirectory: true },
      { uri: "file:///file2.ts", name: "file2.ts", isDirectory: false },
      { uri: "file:///components", name: "components", isDirectory: true },
      { uri: "file:///A.ts", name: "A.ts", isDirectory: false },
    ];

    expect(sortWorkspaceEntries(entries).map((entry) => entry.name)).toEqual([
      "Assets",
      "components",
      "src",
      "A.ts",
      "b.ts",
      "file2.ts",
      "file10.ts",
    ]);
    // The input array is not mutated.
    expect(entries[0].name).toBe("file10.ts");
  });
});

describe("picker helpers", () => {
  test("recognizes cancellation messages from Android and iOS pickers", () => {
    expect(
      isDirectoryPickerCancellation(
        new Error("The file picker was cancelled by the user"),
      ),
    ).toBe(true);
    expect(
      isDirectoryPickerCancellation(new Error("File picking was cancelled by the user")),
    ).toBe(true);
    expect(isDirectoryPickerCancellation("picking canceled")).toBe(true);
    expect(isDirectoryPickerCancellation(new Error("Permission denied"))).toBe(false);
    expect(isDirectoryPickerCancellation(undefined)).toBe(false);
  });

  test("picks a folder and derives its display name", async () => {
    fsState.pickResult =
      "content://com.android.externalstorage.documents/tree/primary%3AProject";

    await expect(pickWorkspaceFolder()).resolves.toEqual({
      uri: fsState.pickResult,
      name: "Project",
    });
  });

  test("returns null when the picker is cancelled and wraps other picker failures", async () => {
    fsState.pickError = new Error("The file picker was cancelled by the user");
    await expect(pickWorkspaceFolder()).resolves.toBeNull();

    fsState.pickError = new Error("picker unavailable");
    await expect(pickWorkspaceFolder()).rejects.toThrow(
      "Could not open the folder picker: picker unavailable",
    );
  });

  test("checks folder accessibility and treats errors as inaccessible", () => {
    fsState.existing.add("content://tree/ok");
    fsState.throwExistsFor.add("content://tree/denied");

    expect(isWorkspaceFolderAccessible("content://tree/ok")).toBe(true);
    expect(isWorkspaceFolderAccessible("content://tree/missing")).toBe(false);
    expect(isWorkspaceFolderAccessible("content://tree/denied")).toBe(false);
  });
});

describe("listWorkspaceDirectory", () => {
  test("lists, names, sorts, and classifies directory entries", async () => {
    const root = "content://com.android.externalstorage.documents/tree/primary%3AProject";
    fsState.entriesByDir.set(root, [
      {
        uri: `${root}/document/primary%3AProject%2Fsrc`,
        kind: "directory",
      },
      {
        uri: `${root}/document/primary%3AProject%2FREADME.md`,
        kind: "file",
      },
      {
        uri: `${root}/document/primary%3AProject%2Findex.ts`,
        kind: "file",
      },
    ]);

    await expect(listWorkspaceDirectory(root)).resolves.toEqual([
      {
        uri: `${root}/document/primary%3AProject%2Fsrc`,
        name: "src",
        isDirectory: true,
      },
      {
        uri: `${root}/document/primary%3AProject%2Findex.ts`,
        name: "index.ts",
        isDirectory: false,
      },
      {
        uri: `${root}/document/primary%3AProject%2FREADME.md`,
        name: "README.md",
        isDirectory: false,
      },
    ]);
  });

  test("wraps listing failures with context", async () => {
    fsState.failList.add("content://tree/denied");
    await expect(listWorkspaceDirectory("content://tree/denied")).rejects.toThrow(
      "Could not read folder: Permission denied",
    );
  });
});

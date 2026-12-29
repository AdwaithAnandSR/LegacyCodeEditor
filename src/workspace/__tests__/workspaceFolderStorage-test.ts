import {
  WORKSPACE_FOLDER_KEY,
  WORKSPACE_FOLDER_VERSION,
  WORKSPACE_FOLDERS_KEY,
  WORKSPACE_FOLDERS_VERSION,
  clearWorkspaceFolder,
  clearWorkspaceFolders,
  parseWorkspaceFolder,
  parseWorkspaceFolders,
  readWorkspaceFolder,
  readWorkspaceFolders,
  writeWorkspaceFolder,
  writeWorkspaceFolders,
  type PersistedWorkspaceFolder,
} from "../workspaceFolderStorage";

beforeEach(() => {
  clearWorkspaceFolder();
  clearWorkspaceFolders();
  jest.restoreAllMocks();
});

describe("workspace folder storage", () => {
  test("round-trips the selected folder and clears it", () => {
    const folder: PersistedWorkspaceFolder = {
      version: WORKSPACE_FOLDER_VERSION,
      uri: "content://com.android.externalstorage.documents/tree/primary%3AProject",
      name: "Project",
    };

    writeWorkspaceFolder(folder);
    expect(readWorkspaceFolder()).toEqual(folder);

    clearWorkspaceFolder();
    expect(readWorkspaceFolder()).toBeNull();
  });

  test("rejects malformed, incomplete, or incompatible payloads", () => {
    expect(parseWorkspaceFolder(null)).toBeNull();
    expect(parseWorkspaceFolder("")).toBeNull();
    expect(parseWorkspaceFolder("{not json")).toBeNull();
    expect(parseWorkspaceFolder("[]")).toBeNull();
    expect(parseWorkspaceFolder(JSON.stringify({ version: 2, uri: "a", name: "b" }))).toBeNull();
    expect(parseWorkspaceFolder(JSON.stringify({ version: 1, uri: "a" }))).toBeNull();
    expect(parseWorkspaceFolder(JSON.stringify({ version: 1, name: "b" }))).toBeNull();
    expect(parseWorkspaceFolder(JSON.stringify({ version: 1, uri: "   ", name: "b" }))).toBeNull();
    expect(parseWorkspaceFolder(JSON.stringify({ version: 1, uri: "a", name: 7 }))).toBeNull();
  });

  test("trims values and bounds overly long fields", () => {
    const parsed = parseWorkspaceFolder(
      JSON.stringify({
        version: 1,
        uri: `  ${"u".repeat(5000)}  `,
        name: `  ${"n".repeat(400)}  `,
      }),
    );
    expect(parsed?.uri).toHaveLength(4096);
    expect(parsed?.name).toHaveLength(255);
    expect(parsed?.uri.startsWith("uuuu")).toBe(true);
    expect(parsed?.name.startsWith("nnnn")).toBe(true);
  });

  test("survives storage driver failures and uses the configured key", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const set = jest.fn();
    const driver = {
      getString: jest.fn(() => {
        throw new Error("read failed");
      }),
      set: jest.fn((key: string, value: string) => {
        set(key, value);
        throw new Error("write failed");
      }),
      remove: jest.fn(() => {
        throw new Error("remove failed");
      }),
    };

    expect(readWorkspaceFolder(driver)).toBeNull();

    writeWorkspaceFolder({ uri: " content://folder ", name: " Project " }, driver);
    expect(set).toHaveBeenCalledWith(
      WORKSPACE_FOLDER_KEY,
      JSON.stringify({
        version: WORKSPACE_FOLDER_VERSION,
        uri: " content://folder ",
        name: " Project ",
      }),
    );

    expect(() => clearWorkspaceFolder(driver)).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(3);
  });
});

describe("workspace folders storage", () => {
  test("round-trips multiple folders, deduplicates them, and clears them", () => {
    const folders = [
      { uri: "content://tree/primary%3AProject", name: "Project" },
      { uri: "content://tree/primary%3ALibrary", name: "Library" },
    ];

    writeWorkspaceFolders([...folders, folders[0]]);
    expect(readWorkspaceFolders()).toEqual(folders);

    clearWorkspaceFolders();
    expect(readWorkspaceFolders()).toEqual([]);
  });

  test("migrates a legacy single-folder payload and removes the legacy key on write", () => {
    writeWorkspaceFolder({ uri: "content://folder", name: "Project" });
    expect(readWorkspaceFolders()).toEqual([
      { uri: "content://folder", name: "Project" },
    ]);

    writeWorkspaceFolders([
      { uri: "content://folder", name: "Project" },
      { uri: "content://second", name: "Second" },
    ]);
    expect(readWorkspaceFolder()).toBeNull();
    expect(readWorkspaceFolders()).toHaveLength(2);
  });

  test("rejects malformed folder lists", () => {
    expect(parseWorkspaceFolders(null)).toBeNull();
    expect(parseWorkspaceFolders("")).toBeNull();
    expect(parseWorkspaceFolders("{not json")).toBeNull();
    expect(parseWorkspaceFolders("[]")).toBeNull();
    expect(
      parseWorkspaceFolders(
        JSON.stringify({ version: 2, folders: [{ uri: "a", name: "b" }] }),
      ),
    ).toBeNull();
    expect(
      parseWorkspaceFolders(
        JSON.stringify({ version: WORKSPACE_FOLDERS_VERSION, folders: "nope" }),
      ),
    ).toBeNull();
    expect(
      parseWorkspaceFolders(
        JSON.stringify({
          version: WORKSPACE_FOLDERS_VERSION,
          folders: [{ uri: "a", name: "b" }, { uri: "   ", name: "c" }],
        }),
      ),
    ).toBeNull();
  });

  test("uses the multi-folder key and bounds stored fields", () => {
    const set = jest.fn();
    const driver = {
      getString: jest.fn(() => undefined),
      set,
      remove: jest.fn(),
    };

    writeWorkspaceFolders(
      [
        {
          uri: `  ${"u".repeat(5000)}  `,
          name: `  ${"n".repeat(400)}  `,
        },
      ],
      driver,
    );

    expect(set).toHaveBeenCalledWith(
      WORKSPACE_FOLDERS_KEY,
      JSON.stringify({
        version: WORKSPACE_FOLDERS_VERSION,
        folders: [
          {
            uri: "  " + "u".repeat(4094),
            name: "  " + "n".repeat(253),
          },
        ],
      }),
    );
    expect(driver.remove).toHaveBeenCalledWith(WORKSPACE_FOLDER_KEY);
  });

  test("survives storage driver failures for lists", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const driver = {
      getString: jest.fn(() => {
        throw new Error("read failed");
      }),
      set: jest.fn(() => {
        throw new Error("write failed");
      }),
      remove: jest.fn(() => {
        throw new Error("remove failed");
      }),
    };

    expect(readWorkspaceFolders(driver)).toEqual([]);
    expect(() => writeWorkspaceFolders([], driver)).not.toThrow();
    expect(() => clearWorkspaceFolders(driver)).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(3);
  });
});

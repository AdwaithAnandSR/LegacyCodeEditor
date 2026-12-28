import {
  WORKSPACE_FOLDER_KEY,
  WORKSPACE_FOLDER_VERSION,
  clearWorkspaceFolder,
  parseWorkspaceFolder,
  readWorkspaceFolder,
  writeWorkspaceFolder,
  type PersistedWorkspaceFolder,
} from "../workspaceFolderStorage";

beforeEach(() => {
  clearWorkspaceFolder();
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

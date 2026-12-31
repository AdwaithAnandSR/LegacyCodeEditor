import {
  createWorkspaceExplorerStore,
  type WorkspaceExplorerDependencies,
} from "../workspaceExplorerStore";
import type {
  WorkspaceEntry,
  WorkspaceFolder,
  WorkspaceMutationResult,
} from "../workspaceFiles";

jest.mock("../../editor/EditorStateManager", () => ({
  EditorStateManager: class MockEditorStateManager {},
}));

const ROOT: WorkspaceFolder = {
  uri: "content://tree/primary%3AProject",
  name: "Project",
};
const OTHER_ROOT: WorkspaceFolder = {
  uri: "content://tree/primary%3AOther",
  name: "Other",
};
const APP_DOCUMENTS: WorkspaceFolder = {
  uri: "file:///app/documents/documents",
  name: "App Documents",
};

function dirEntry(name: string, parent = ROOT.uri): WorkspaceEntry {
  return {
    uri: `${parent}/dir/${name}`,
    name,
    isDirectory: true,
  };
}

function fileEntry(name: string, parent = ROOT.uri): WorkspaceEntry {
  return {
    uri: `${parent}/file/${name}`,
    name,
    isDirectory: false,
  };
}

function makeDeps(
  overrides: Partial<WorkspaceExplorerDependencies> = {},
): WorkspaceExplorerDependencies {
  return {
    pickFolder: jest.fn(async () => null),
    listDirectory: jest.fn(async () => []),
    isFolderAccessible: jest.fn(() => true),
    readFolders: jest.fn(() => []),
    writeFolders: jest.fn(),
    clearFolders: jest.fn(),
    getAppDocumentsFolder: jest.fn(() => null),
    pickFiles: jest.fn(async () => []),
    createFile: jest.fn(async (_directory, name) => ({
      uri: `create:///${name}`,
      name,
      uriMap: {},
    })),
    createFolder: jest.fn(async (_directory, name) => ({
      uri: `create-dir:///${name}`,
      name,
      uriMap: {},
    })),
    copyEntry: jest.fn(async (_source, _destination, name) => ({
      uri: `copy:///${name}`,
      name,
      uriMap: {},
    })),
    moveEntry: jest.fn(async (_source, _destination, name) => ({
      uri: `move:///${name}`,
      name,
      uriMap: {},
    })),
    renameEntry: jest.fn(async (source, _parent, name) => ({
      uri: `${source.uri}-renamed`,
      name,
      uriMap: { [source.uri]: `${source.uri}-renamed` },
    })),
    deleteEntry: jest.fn(async () => undefined),
    insertFiles: jest.fn(async (_destination, files) =>
      files.map((file) => ({
        uri: `${file.uri}-inserted`,
        name: file.name,
        uriMap: { [file.uri]: `${file.uri}-inserted` },
      })),
    ),
    updateDocumentPaths: jest.fn(),
    detachDocumentsUnder: jest.fn(),
    ...overrides,
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function setupChosenFolder(
  deps: WorkspaceExplorerDependencies,
  rootEntries: WorkspaceEntry[],
  folder: WorkspaceFolder = ROOT,
) {
  const store = createWorkspaceExplorerStore(deps);
  jest.mocked(deps.pickFolder).mockResolvedValue(folder);
  jest.mocked(deps.listDirectory).mockResolvedValue(rootEntries);
  await store.getState().chooseFolder();
  return store;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe("workspace explorer initialization", () => {
  test("stays uninitialized while loading and deduplicates concurrent calls", async () => {
    const listing = deferred<WorkspaceEntry[]>();
    const appFile = fileEntry("notes.ts", APP_DOCUMENTS.uri);
    const deps = makeDeps({
      getAppDocumentsFolder: jest.fn(() => APP_DOCUMENTS),
      listDirectory: jest.fn(() => listing.promise),
    });
    const store = createWorkspaceExplorerStore(deps);

    const first = store.getState().initialize();
    const second = store.getState().initialize();
    expect(second).toBe(first);
    expect(store.getState()).toMatchObject({
      initialized: false,
      initializing: true,
      appDocumentsFolder: null,
    });

    await store.getState().chooseFolder();
    expect(deps.pickFolder).not.toHaveBeenCalled();

    listing.resolve([appFile]);
    await first;

    expect(deps.listDirectory).toHaveBeenCalledTimes(1);
    expect(store.getState()).toMatchObject({
      initialized: true,
      initializing: false,
      appDocumentsFolder: APP_DOCUMENTS,
      entriesByDir: { [APP_DOCUMENTS.uri]: [appFile] },
    });
  });

  test("finishes empty when no folder was persisted", async () => {
    const deps = makeDeps();
    const store = createWorkspaceExplorerStore(deps);

    await store.getState().initialize();

    expect(store.getState()).toMatchObject({
      folders: [],
      entriesByDir: {},
      initialized: true,
      initializing: false,
      notice: null,
      error: null,
    });
    expect(deps.readFolders).toHaveBeenCalledTimes(1);
    expect(deps.isFolderAccessible).not.toHaveBeenCalled();
    expect(deps.listDirectory).not.toHaveBeenCalled();
  });

  test("restores the persisted folder and lists its root once", async () => {
    const rootEntries = [dirEntry("src"), fileEntry("README.md")];
    const deps = makeDeps({
      readFolders: jest.fn(() => [ROOT]),
      listDirectory: jest.fn(async () => rootEntries),
    });
    const store = createWorkspaceExplorerStore(deps);

    await store.getState().initialize();

    expect(store.getState()).toMatchObject({
      folders: [ROOT],
      entriesByDir: { [ROOT.uri]: rootEntries },
      expandedDirs: {},
      errorByDir: {},
      initialized: true,
      initializing: false,
      notice: null,
    });
    expect(deps.listDirectory).toHaveBeenCalledWith(ROOT.uri);

    await store.getState().initialize();
    expect(deps.listDirectory).toHaveBeenCalledTimes(1);
    expect(deps.readFolders).toHaveBeenCalledTimes(1);
  });

  test("restores multiple persisted folders and lists every root", async () => {
    const rootEntries = [fileEntry("main.ts")];
    const otherEntries = [fileEntry("lib.ts", OTHER_ROOT.uri)];
    const deps = makeDeps({
      readFolders: jest.fn(() => [ROOT, OTHER_ROOT]),
      listDirectory: jest.fn(async (uri) =>
        uri === ROOT.uri ? rootEntries : otherEntries,
      ),
    });
    const store = createWorkspaceExplorerStore(deps);

    await store.getState().initialize();

    expect(store.getState().folders).toEqual([ROOT, OTHER_ROOT]);
    expect(store.getState().entriesByDir).toEqual({
      [ROOT.uri]: rootEntries,
      [OTHER_ROOT.uri]: otherEntries,
    });
    expect(deps.listDirectory).toHaveBeenCalledWith(ROOT.uri);
    expect(deps.listDirectory).toHaveBeenCalledWith(OTHER_ROOT.uri);
    expect(deps.writeFolders).not.toHaveBeenCalled();
  });

  test("clears stale folder access and explains why", async () => {
    const deps = makeDeps({
      readFolders: jest.fn(() => [ROOT]),
      isFolderAccessible: jest.fn(() => false),
    });
    const store = createWorkspaceExplorerStore(deps);

    await store.getState().initialize();

    expect(deps.clearFolders).toHaveBeenCalledTimes(1);
    expect(deps.listDirectory).not.toHaveBeenCalled();
    expect(store.getState()).toMatchObject({
      folders: [],
      entriesByDir: {},
      initializing: false,
      initialized: true,
    });
    expect(store.getState().notice).toContain("no longer available");
  });

  test("clears persisted folders when restoring their listings fails", async () => {
    const deps = makeDeps({
      readFolders: jest.fn(() => [ROOT]),
      listDirectory: jest.fn(async () => {
        throw new Error("Permission denied");
      }),
    });
    const store = createWorkspaceExplorerStore(deps);

    await store.getState().initialize();

    expect(deps.clearFolders).toHaveBeenCalledTimes(1);
    expect(store.getState()).toMatchObject({
      folders: [],
      entriesByDir: {},
      initializing: false,
      initialized: true,
    });
    expect(store.getState().notice).toBe(
      "Could not restore the folder: Permission denied",
    );
  });

  test("keeps restorable folders and drops unavailable ones", async () => {
    const rootEntries = [fileEntry("main.ts")];
    const deps = makeDeps({
      readFolders: jest.fn(() => [ROOT, OTHER_ROOT]),
      listDirectory: jest.fn(async (uri) => {
        if (uri === OTHER_ROOT.uri) throw new Error("Permission denied");
        return rootEntries;
      }),
    });
    const store = createWorkspaceExplorerStore(deps);

    await store.getState().initialize();

    expect(deps.writeFolders).toHaveBeenCalledWith([ROOT]);
    expect(deps.clearFolders).not.toHaveBeenCalled();
    expect(store.getState()).toMatchObject({
      folders: [ROOT],
      entriesByDir: { [ROOT.uri]: rootEntries },
      initializing: false,
      notice: "Could not restore 1 folder: Permission denied",
    });
  });
});

describe("workspace explorer folder selection", () => {
  test("chooses a folder, lists it, and persists it", async () => {
    const rootEntries = [fileEntry("main.ts")];
    const deps = makeDeps();
    jest.mocked(deps.pickFolder).mockResolvedValue(ROOT);
    jest.mocked(deps.listDirectory).mockResolvedValue(rootEntries);
    const store = createWorkspaceExplorerStore(deps);

    await store.getState().chooseFolder();

    expect(deps.writeFolders).toHaveBeenCalledWith([ROOT]);
    expect(deps.listDirectory).toHaveBeenCalledWith(ROOT.uri);
    expect(store.getState()).toMatchObject({
      folders: [ROOT],
      entriesByDir: { [ROOT.uri]: rootEntries },
      expandedDirs: {},
      loadingDirs: {},
      errorByDir: {},
      initialized: true,
      busy: false,
      error: null,
      notice: null,
    });
  });

  test("adds another folder while keeping existing folders and tree state", async () => {
    const deps = makeDeps();
    const src = dirEntry("src");
    const store = await setupChosenFolder(deps, [src]);
    jest.mocked(deps.listDirectory).mockResolvedValue([fileEntry("index.ts", src.uri)]);
    await store.getState().toggleDirectory(src.uri);
    expect(store.getState().expandedDirs[src.uri]).toBe(true);

    const otherEntries = [fileEntry("main.ts", OTHER_ROOT.uri)];
    jest.mocked(deps.pickFolder).mockResolvedValue(OTHER_ROOT);
    jest.mocked(deps.listDirectory).mockResolvedValue(otherEntries);

    await store.getState().chooseFolder();

    expect(deps.writeFolders).toHaveBeenLastCalledWith([ROOT, OTHER_ROOT]);
    expect(store.getState()).toMatchObject({
      folders: [ROOT, OTHER_ROOT],
      entriesByDir: {
        [ROOT.uri]: [src],
        [src.uri]: [fileEntry("index.ts", src.uri)],
        [OTHER_ROOT.uri]: otherEntries,
      },
      expandedDirs: { [src.uri]: true },
      errorByDir: {},
    });
  });

  test("does not add the same folder twice", async () => {
    const deps = makeDeps();
    const rootEntries = [fileEntry("main.ts")];
    const store = await setupChosenFolder(deps, rootEntries);
    const listDirectory = jest.mocked(deps.listDirectory);

    await store.getState().chooseFolder();

    expect(store.getState().notice).toBe("That folder is already open.");
    expect(store.getState().folders).toEqual([ROOT]);
    expect(deps.writeFolders).toHaveBeenCalledTimes(1);
    expect(listDirectory).toHaveBeenCalledTimes(1);
  });

  test("stays quiet when the picker is canceled", async () => {
    const deps = makeDeps();
    jest.mocked(deps.pickFolder).mockResolvedValue(null);
    const store = createWorkspaceExplorerStore(deps);

    await store.getState().chooseFolder();

    expect(store.getState()).toMatchObject({
      folders: [],
      busy: false,
      error: null,
      entriesByDir: {},
    });
    expect(deps.writeFolders).not.toHaveBeenCalled();
    expect(deps.listDirectory).not.toHaveBeenCalled();
  });

  test("reports picker failures without persisting", async () => {
    const deps = makeDeps();
    jest.mocked(deps.pickFolder).mockRejectedValue(new Error("picker crashed"));
    const store = createWorkspaceExplorerStore(deps);

    await store.getState().chooseFolder();

    expect(store.getState()).toMatchObject({
      folders: [],
      busy: false,
      error: "picker crashed",
    });
    expect(deps.writeFolders).not.toHaveBeenCalled();
  });

  test("reports listing failures without replacing current folders", async () => {
    const deps = makeDeps();
    const store = await setupChosenFolder(deps, [fileEntry("one.ts")]);
    const previousEntries = store.getState().entriesByDir;

    jest.mocked(deps.pickFolder).mockResolvedValue(OTHER_ROOT);
    jest.mocked(deps.listDirectory).mockRejectedValue(new Error("Permission denied"));

    await store.getState().chooseFolder();

    expect(store.getState()).toMatchObject({
      folders: [ROOT],
      entriesByDir: previousEntries,
      busy: false,
      error: "Permission denied",
    });
    expect(deps.writeFolders).toHaveBeenCalledTimes(1);
  });
});

describe("workspace explorer lazy directory loading", () => {
  test("expands folders lazily, then collapses and re-expands from cache", async () => {
    const deps = makeDeps();
    const src = dirEntry("src");
    const index = fileEntry("index.ts", src.uri);
    const store = await setupChosenFolder(deps, [src]);

    const listing = deferred<WorkspaceEntry[]>();
    const listDirectory = jest.mocked(deps.listDirectory);
    listDirectory.mockClear();
    listDirectory.mockReturnValue(listing.promise);

    const expanding = store.getState().toggleDirectory(src.uri);
    expect(store.getState().expandedDirs[src.uri]).toBe(true);
    expect(store.getState().loadingDirs[src.uri]).toBe(true);
    // Yields to the UI thread so the loading state can paint before listing.
    expect(listDirectory).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(listDirectory).toHaveBeenCalledWith(src.uri);

    // Duplicate taps while a folder is loading are ignored.
    await store.getState().toggleDirectory(src.uri);
    expect(store.getState().loadingDirs[src.uri]).toBe(true);

    listing.resolve([index]);
    await expanding;

    expect(store.getState()).toMatchObject({
      expandedDirs: { [src.uri]: true },
      loadingDirs: {},
      errorByDir: {},
      entriesByDir: { [ROOT.uri]: [src], [src.uri]: [index] },
    });

    await store.getState().toggleDirectory(src.uri);
    expect(store.getState().expandedDirs[src.uri]).toBeUndefined();
    expect(listDirectory).toHaveBeenCalledTimes(1);

    await store.getState().toggleDirectory(src.uri);
    expect(store.getState().expandedDirs[src.uri]).toBe(true);
    expect(listDirectory).toHaveBeenCalledTimes(1);
  });

  test("records folder listing errors and retries on reload", async () => {
    const deps = makeDeps();
    const src = dirEntry("src");
    const index = fileEntry("index.ts", src.uri);
    const store = await setupChosenFolder(deps, [src]);

    let shouldFail = true;
    const listDirectory = jest.mocked(deps.listDirectory);
    listDirectory.mockClear();
    listDirectory.mockImplementation(async (uri) => {
      if (uri !== src.uri) return [];
      if (shouldFail) throw new Error("Permission denied");
      return [index];
    });

    await store.getState().toggleDirectory(src.uri);
    expect(store.getState()).toMatchObject({
      expandedDirs: { [src.uri]: true },
      loadingDirs: {},
      errorByDir: { [src.uri]: "Permission denied" },
      entriesByDir: { [ROOT.uri]: [src] },
    });

    shouldFail = false;
    await store.getState().reloadDirectory(src.uri);
    expect(store.getState()).toMatchObject({
      expandedDirs: { [src.uri]: true },
      loadingDirs: {},
      errorByDir: {},
      entriesByDir: { [ROOT.uri]: [src], [src.uri]: [index] },
    });
  });

  test("ignores toggles without an active folder", async () => {
    const deps = makeDeps();
    const store = createWorkspaceExplorerStore(deps);

    await store.getState().toggleDirectory("content://tree/dir");
    expect(deps.listDirectory).not.toHaveBeenCalled();
    expect(store.getState().expandedDirs).toEqual({});
  });
});

describe("workspace explorer refresh", () => {
  function buildListings() {
    const src = dirEntry("src");
    const utils = dirEntry("utils", src.uri);
    const assets = dirEntry("assets");
    const readme = fileEntry("README.md");
    const index = fileEntry("index.ts", src.uri);
    const math = fileEntry("math.ts", utils.uri);
    const logo = fileEntry("logo.png", assets.uri);
    const listings = new Map<string, WorkspaceEntry[]>([
      [ROOT.uri, [src, assets, readme]],
      [src.uri, [index, utils]],
      [utils.uri, [math]],
      [assets.uri, [logo]],
    ]);
    return { src, utils, assets, readme, index, math, listings };
  }

  test("reloads expanded branches while keeping collapsed caches", async () => {
    const deps = makeDeps();
    const { src, utils, assets, readme, index, math, listings } = buildListings();
    const listDirectory = jest.mocked(deps.listDirectory);
    listDirectory.mockImplementation(async (uri) => listings.get(uri) ?? []);
    const store = createWorkspaceExplorerStore(deps);
    jest.mocked(deps.pickFolder).mockResolvedValue(ROOT);

    await store.getState().chooseFolder();
    await store.getState().toggleDirectory(src.uri);
    await store.getState().toggleDirectory(utils.uri);
    await store.getState().toggleDirectory(assets.uri);
    await store.getState().toggleDirectory(assets.uri);

    const newRootFile = fileEntry("CHANGELOG.md");
    const newSrcFile = fileEntry("app.ts", src.uri);
    const newMathFile = fileEntry("new-math.ts", utils.uri);
    const updatedListings = new Map<string, WorkspaceEntry[]>([
      [ROOT.uri, [src, assets, readme, newRootFile]],
      [src.uri, [index, utils, newSrcFile]],
      [utils.uri, [math, newMathFile]],
      [assets.uri, [fileEntry("new-logo.png", assets.uri)]],
    ]);
    listDirectory.mockClear();
    listDirectory.mockImplementation(async (uri) => updatedListings.get(uri) ?? []);

    const refreshing = store.getState().refresh();
    expect(store.getState().refreshing).toBe(true);
    await refreshing;

    const state = store.getState();
    expect(state.refreshing).toBe(false);
    expect(state.error).toBeNull();
    expect(state.expandedDirs).toEqual({ [src.uri]: true, [utils.uri]: true });
    expect(Object.keys(state.entriesByDir).sort()).toEqual(
      [ROOT.uri, src.uri, utils.uri, assets.uri].sort(),
    );
    expect(state.entriesByDir[ROOT.uri]).toContain(newRootFile);
    expect(state.entriesByDir[src.uri]).toContain(newSrcFile);
    expect(state.entriesByDir[utils.uri]).toContain(newMathFile);
    expect(state.entriesByDir[assets.uri]).toEqual(listings.get(assets.uri));
    expect(listDirectory).toHaveBeenCalledWith(ROOT.uri);
    expect(listDirectory).toHaveBeenCalledWith(src.uri);
    expect(listDirectory).toHaveBeenCalledWith(utils.uri);
    expect(listDirectory).not.toHaveBeenCalledWith(assets.uri);
  });

  test("prunes cached collapsed branches removed from refreshed parents", async () => {
    const deps = makeDeps();
    const { src, assets, listings } = buildListings();
    const listDirectory = jest.mocked(deps.listDirectory);
    listDirectory.mockImplementation(async (uri) => listings.get(uri) ?? []);
    const store = createWorkspaceExplorerStore(deps);
    jest.mocked(deps.pickFolder).mockResolvedValue(ROOT);

    await store.getState().chooseFolder();
    await store.getState().toggleDirectory(src.uri);
    await store.getState().toggleDirectory(assets.uri);
    await store.getState().toggleDirectory(assets.uri);
    expect(store.getState().entriesByDir[assets.uri]).toBeDefined();

    listDirectory.mockImplementation(async (uri) => {
      if (uri === ROOT.uri) return [src];
      return listings.get(uri) ?? [];
    });
    await store.getState().refresh();

    expect(store.getState().entriesByDir[assets.uri]).toBeUndefined();
    expect(store.getState().entriesByDir[src.uri]).toBeDefined();
  });

  test("bounds concurrent directory listings during refresh", async () => {
    const deps = makeDeps();
    const folders = Array.from({ length: 10 }, (_, index) => dirEntry(`dir-${index}`));
    let active = 0;
    let maxActive = 0;
    const listDirectory = jest.mocked(deps.listDirectory);
    listDirectory.mockImplementation(async (uri) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active -= 1;
      if (uri === ROOT.uri) return folders;
      return [];
    });
    const store = createWorkspaceExplorerStore(deps);
    jest.mocked(deps.pickFolder).mockResolvedValue(ROOT);
    await store.getState().chooseFolder();
    for (const folder of folders) {
      maxActive = 0;
      await store.getState().toggleDirectory(folder.uri);
    }

    maxActive = 0;
    await store.getState().refresh();

    expect(maxActive).toBeLessThanOrEqual(4);
    expect(maxActive).toBeGreaterThan(1);
  });

  test("refreshes every open root and preserves expanded branches in each", async () => {
    const rootSrc = dirEntry("src", ROOT.uri);
    const rootFile = fileEntry("main.ts", ROOT.uri);
    const otherSrc = dirEntry("lib", OTHER_ROOT.uri);
    const otherFile = fileEntry("index.ts", OTHER_ROOT.uri);
    let includeNewFiles = false;

    const deps = makeDeps();
    const listDirectory = jest.mocked(deps.listDirectory);
    listDirectory.mockImplementation(async (uri) => {
      if (uri === ROOT.uri) {
        return includeNewFiles ? [rootSrc, rootFile, fileEntry("new.ts")] : [rootSrc, rootFile];
      }
      if (uri === rootSrc.uri) return [fileEntry("child.ts", rootSrc.uri)];
      if (uri === OTHER_ROOT.uri) return [otherSrc, otherFile];
      if (uri === otherSrc.uri) return [fileEntry("utils.ts", otherSrc.uri)];
      return [];
    });
    jest.mocked(deps.pickFolder)
      .mockResolvedValueOnce(ROOT)
      .mockResolvedValueOnce(OTHER_ROOT);
    const store = createWorkspaceExplorerStore(deps);

    await store.getState().chooseFolder();
    await store.getState().chooseFolder();
    await store.getState().toggleDirectory(rootSrc.uri);
    await store.getState().toggleDirectory(otherSrc.uri);

    includeNewFiles = true;
    await store.getState().refresh();

    expect(store.getState().expandedDirs).toEqual({
      [rootSrc.uri]: true,
      [otherSrc.uri]: true,
    });
    expect(store.getState().entriesByDir[ROOT.uri]).toContainEqual(fileEntry("new.ts"));
    expect(store.getState().entriesByDir[rootSrc.uri]).toEqual([
      fileEntry("child.ts", rootSrc.uri),
    ]);
    expect(store.getState().entriesByDir[otherSrc.uri]).toEqual([
      fileEntry("utils.ts", otherSrc.uri),
    ]);
  });

  test("keeps current state when refreshing a root fails", async () => {
    const deps = makeDeps();
    const src = dirEntry("src");
    const store = await setupChosenFolder(deps, [src]);
    await store.getState().toggleDirectory(src.uri);
    const previous = store.getState();

    jest.mocked(deps.listDirectory).mockRejectedValue(new Error("Device offline"));

    await store.getState().refresh();

    const state = store.getState();
    expect(state).toMatchObject({
      folders: [ROOT],
      refreshing: false,
      error: "Device offline",
    });
    expect(state.entriesByDir).toBe(previous.entriesByDir);
    expect(state.expandedDirs).toBe(previous.expandedDirs);
  });

  test("records errors for expanded folders that disappear", async () => {
    const deps = makeDeps();
    const src = dirEntry("src");
    const store = await setupChosenFolder(deps, [src]);
    await store.getState().toggleDirectory(src.uri);

    jest.mocked(deps.listDirectory).mockImplementation(async (uri) => {
      if (uri === ROOT.uri) return [src];
      throw new Error("Permission denied");
    });

    await store.getState().refresh();

    expect(store.getState()).toMatchObject({
      refreshing: false,
      expandedDirs: { [src.uri]: true },
      errorByDir: { [src.uri]: "Permission denied" },
      entriesByDir: { [ROOT.uri]: [src] },
    });
  });
});

describe("workspace explorer root folding", () => {
  test("toggles a root collapsed state and ignores unknown roots", async () => {
    const deps = makeDeps();
    const store = await setupChosenFolder(deps, [dirEntry("src")]);

    expect(store.getState().collapsedRoots).toEqual({});

    store.getState().toggleRoot(ROOT.uri);
    expect(store.getState().collapsedRoots).toEqual({ [ROOT.uri]: true });

    store.getState().toggleRoot("content://tree/unknown");
    expect(store.getState().collapsedRoots).toEqual({ [ROOT.uri]: true });

    store.getState().toggleRoot(ROOT.uri);
    expect(store.getState().collapsedRoots).toEqual({});
  });

  test("preserves collapsed roots across refresh and clears them on removal", async () => {
    const deps = makeDeps();
    const store = await setupChosenFolder(deps, [fileEntry("main.ts")]);
    jest.mocked(deps.pickFolder).mockResolvedValue(OTHER_ROOT);
    jest.mocked(deps.listDirectory).mockResolvedValue([fileEntry("lib.ts", OTHER_ROOT.uri)]);
    await store.getState().chooseFolder();

    store.getState().toggleRoot(ROOT.uri);
    await store.getState().refresh();
    expect(store.getState().collapsedRoots).toEqual({ [ROOT.uri]: true });

    store.getState().removeFolder(ROOT.uri);
    expect(store.getState().collapsedRoots).toEqual({});
  });
});

describe("workspace explorer cleanup and stale requests", () => {
  test("removeFolder clears only the removed folder's state and persists the rest", async () => {
    const deps = makeDeps();
    const src = dirEntry("src");
    const otherEntries = [fileEntry("lib.ts", OTHER_ROOT.uri)];
    const store = await setupChosenFolder(deps, [src]);
    const rootChild = fileEntry("index.ts", src.uri);
    jest.mocked(deps.listDirectory).mockImplementation(async (uri) =>
      uri === src.uri ? [rootChild] : [],
    );
    await store.getState().toggleDirectory(src.uri);

    jest.mocked(deps.pickFolder).mockResolvedValue(OTHER_ROOT);
    jest.mocked(deps.listDirectory).mockResolvedValue(otherEntries);
    await store.getState().chooseFolder();

    store.getState().removeFolder(ROOT.uri);

    expect(deps.writeFolders).toHaveBeenLastCalledWith([OTHER_ROOT]);
    expect(deps.clearFolders).not.toHaveBeenCalled();
    expect(store.getState()).toMatchObject({
      folders: [OTHER_ROOT],
      entriesByDir: { [OTHER_ROOT.uri]: otherEntries },
      expandedDirs: {},
      loadingDirs: {},
      errorByDir: {},
    });

    store.getState().removeFolder(OTHER_ROOT.uri);
    expect(deps.clearFolders).toHaveBeenCalledTimes(1);
    expect(store.getState().folders).toEqual([]);
  });

  test("closeFolder clears explorer state and persisted folders", async () => {
    const deps = makeDeps();
    const store = await setupChosenFolder(deps, [dirEntry("src")]);

    store.getState().closeFolder();

    expect(deps.clearFolders).toHaveBeenCalledTimes(1);
    expect(store.getState()).toMatchObject({
      folders: [],
      entriesByDir: {},
      expandedDirs: {},
      loadingDirs: {},
      errorByDir: {},
      busy: false,
      refreshing: false,
      error: null,
      notice: null,
    });
  });

  test("dropping a folder picker result after closing the folder", async () => {
    const deps = makeDeps();
    const listing = deferred<WorkspaceEntry[]>();
    jest.mocked(deps.pickFolder).mockResolvedValue(ROOT);
    jest.mocked(deps.listDirectory).mockReturnValue(listing.promise);
    const store = createWorkspaceExplorerStore(deps);

    const choosing = store.getState().chooseFolder();
    await Promise.resolve();
    expect(deps.listDirectory).toHaveBeenCalledWith(ROOT.uri);

    store.getState().closeFolder();
    listing.resolve([fileEntry("stale.ts")]);
    await choosing;

    expect(deps.writeFolders).not.toHaveBeenCalled();
    expect(store.getState()).toMatchObject({
      folders: [],
      entriesByDir: {},
      busy: false,
      error: null,
    });
  });

  test("dropping a directory listing after closing the folder", async () => {
    const deps = makeDeps();
    const src = dirEntry("src");
    const store = await setupChosenFolder(deps, [src]);

    const listing = deferred<WorkspaceEntry[]>();
    jest.mocked(deps.listDirectory).mockReturnValue(listing.promise);
    const expanding = store.getState().toggleDirectory(src.uri);

    store.getState().closeFolder();
    listing.resolve([fileEntry("stale.ts", src.uri)]);
    await expanding;

    expect(store.getState()).toMatchObject({
      folders: [],
      entriesByDir: {},
      expandedDirs: {},
      loadingDirs: {},
    });
  });

  test("dropping a directory listing after its folder is removed", async () => {
    const deps = makeDeps();
    const src = dirEntry("src");
    const store = await setupChosenFolder(deps, [src]);

    const listing = deferred<WorkspaceEntry[]>();
    jest.mocked(deps.listDirectory).mockReturnValue(listing.promise);
    const expanding = store.getState().toggleDirectory(src.uri);

    store.getState().removeFolder(ROOT.uri);
    listing.resolve([fileEntry("stale.ts", src.uri)]);
    await expanding;

    expect(store.getState()).toMatchObject({
      folders: [],
      entriesByDir: {},
      expandedDirs: {},
      loadingDirs: {},
    });
  });

  test("dropping a refresh result after closing the folder", async () => {
    const deps = makeDeps();
    const store = await setupChosenFolder(deps, [fileEntry("main.ts")]);

    const listing = deferred<WorkspaceEntry[]>();
    jest.mocked(deps.listDirectory).mockReturnValue(listing.promise);
    const refreshing = store.getState().refresh();

    store.getState().closeFolder();
    listing.resolve([fileEntry("stale.ts")]);
    await refreshing;

    expect(store.getState()).toMatchObject({
      folders: [],
      entriesByDir: {},
      refreshing: false,
    });
  });

  test("clearError only resets the top-level error message", async () => {
    const deps = makeDeps();
    jest.mocked(deps.pickFolder).mockRejectedValue(new Error("picker failed"));
    const store = createWorkspaceExplorerStore(deps);

    await store.getState().chooseFolder();
    expect(store.getState().error).toBe("picker failed");

    store.getState().clearError();
    expect(store.getState().error).toBeNull();
  });
});

describe("workspace explorer context actions", () => {
  test("renames the display name of a workspace root folder", async () => {
    const deps = makeDeps();
    const store = await setupChosenFolder(deps, [fileEntry("main.ts")]);

    store.getState().renameFolder(ROOT.uri, "  New Name  ");

    expect(store.getState().folders).toEqual([{ ...ROOT, name: "New Name" }]);
    expect(deps.writeFolders).toHaveBeenLastCalledWith([
      { ...ROOT, name: "New Name" },
    ]);
    expect(store.getState().notice).toBe('Renamed folder to "New Name".');

    store.getState().renameFolder(ROOT.uri, "bad/name");
    expect(store.getState().error).toContain("slashes");
    expect(store.getState().folders[0].name).toBe("New Name");
  });

  test("renames an entry, updates open document paths, and refreshes", async () => {
    const deps = makeDeps();
    const main = fileEntry("main.ts");
    jest.mocked(deps.listDirectory).mockImplementation(async (uri) =>
      uri === ROOT.uri ? [main] : [],
    );
    const store = await setupChosenFolder(deps, [main]);
    const renamedUri = `${ROOT.uri}/file/renamed.ts`;
    jest.mocked(deps.renameEntry).mockResolvedValue({
      uri: renamedUri,
      name: "renamed.ts",
      uriMap: { [main.uri]: renamedUri },
    });

    await store.getState().renameEntry(main, "renamed.ts");

    expect(deps.renameEntry).toHaveBeenCalledWith(main, ROOT.uri, "renamed.ts");
    expect(deps.updateDocumentPaths).toHaveBeenCalledWith([
      { from: main.uri, to: renamedUri, title: "renamed.ts" },
    ]);
    expect(store.getState().busy).toBe(false);
    expect(store.getState().notice).toBe('Renamed "main.ts" to "renamed.ts".');
    expect(deps.listDirectory).toHaveBeenCalledWith(ROOT.uri);
  });

  test("reports rename failures and rejects invalid names without touching files", async () => {
    const deps = makeDeps();
    const main = fileEntry("main.ts");
    const store = await setupChosenFolder(deps, [main]);

    await store.getState().renameEntry(main, "  ");
    expect(store.getState().error).toBe("Name cannot be empty.");
    expect(deps.renameEntry).not.toHaveBeenCalled();

    jest.mocked(deps.renameEntry).mockRejectedValue(new Error("Permission denied"));
    await store.getState().renameEntry(main, "other.ts");
    expect(store.getState()).toMatchObject({
      busy: false,
      error: "Permission denied",
      notice: null,
    });
  });

  test("deletes an entry, detaches its open documents, and clears stale clipboard", async () => {
    const deps = makeDeps();
    const main = fileEntry("main.ts");
    const src = dirEntry("src");
    const store = await setupChosenFolder(deps, [main, src]);
    store.getState().copyEntry(main);

    await store.getState().deleteEntry(main);

    expect(deps.deleteEntry).toHaveBeenCalledWith(main.uri, false, "file");
    expect(deps.detachDocumentsUnder).toHaveBeenCalledWith(main.uri);
    expect(store.getState().clipboard).toBeNull();
    expect(store.getState()).toMatchObject({
      busy: false,
      notice: 'Deleted "main.ts".',
      error: null,
    });
  });

  test("inserts picked files into a folder", async () => {
    const deps = makeDeps();
    const store = await setupChosenFolder(deps, []);
    const picked = {
      uri: "content://picked/notes.md",
      name: "notes.md",
      mimeType: "text/markdown",
    };
    jest.mocked(deps.pickFiles).mockResolvedValue([picked]);
    const inserted = {
      uri: `${ROOT.uri}/document/notes.md`,
      name: "notes.md",
      uriMap: { [picked.uri]: `${ROOT.uri}/document/notes.md` },
    };
    jest.mocked(deps.insertFiles).mockResolvedValue([inserted]);

    await store.getState().insertFiles(ROOT.uri);

    expect(deps.pickFiles).toHaveBeenCalledTimes(1);
    expect(deps.insertFiles).toHaveBeenCalledWith(ROOT.uri, [picked]);
    expect(store.getState()).toMatchObject({
      busy: false,
      error: null,
      notice: "Inserted 1 file.",
    });
  });

  test("canceling the insert file picker leaves the explorer quiet", async () => {
    const deps = makeDeps();
    const store = await setupChosenFolder(deps, []);
    jest.mocked(deps.pickFiles).mockResolvedValue([]);

    await store.getState().insertFiles(ROOT.uri);

    expect(deps.insertFiles).not.toHaveBeenCalled();
    expect(store.getState()).toMatchObject({
      busy: false,
      error: null,
      notice: null,
    });
  });

  test("copies a file into the same folder with a unique name", async () => {
    const deps = makeDeps();
    const main = fileEntry("main.ts");
    jest.mocked(deps.listDirectory).mockImplementation(async (uri) =>
      uri === ROOT.uri ? [main] : [],
    );
    const store = await setupChosenFolder(deps, [main]);
    const copiedUri = `${ROOT.uri}/file/main (1).ts`;
    jest.mocked(deps.copyEntry).mockResolvedValue({
      uri: copiedUri,
      name: "main (1).ts",
      uriMap: { [main.uri]: copiedUri },
    });

    store.getState().copyEntry(main);
    expect(store.getState().clipboard).toEqual({
      mode: "copy",
      uri: main.uri,
      name: "main.ts",
      isDirectory: false,
    });

    await store.getState().pasteEntry(ROOT.uri);

    expect(deps.copyEntry).toHaveBeenCalledWith(main, ROOT.uri, "main (1).ts");
    expect(deps.updateDocumentPaths).not.toHaveBeenCalled();
    expect(store.getState().clipboard?.mode).toBe("copy");
    expect(store.getState()).toMatchObject({
      busy: false,
      notice: 'Copied "main.ts" as "main (1).ts".',
      error: null,
    });
  });

  test("cuts a file into another folder, updates document paths, and clears clipboard", async () => {
    const deps = makeDeps();
    const main = fileEntry("main.ts", ROOT.uri);
    const store = await setupChosenFolder(deps, [main]);
    jest.mocked(deps.listDirectory).mockImplementation(async (uri) => {
      if (uri === ROOT.uri) return [main];
      if (uri === OTHER_ROOT.uri) return [];
      return [];
    });
    jest.mocked(deps.pickFolder).mockResolvedValue(OTHER_ROOT);
    await store.getState().chooseFolder();
    const movedUri = `${OTHER_ROOT.uri}/file/main.ts`;
    jest.mocked(deps.moveEntry).mockResolvedValue({
      uri: movedUri,
      name: "main.ts",
      uriMap: { [main.uri]: movedUri },
    });

    store.getState().cutEntry(main);
    await store.getState().pasteEntry(OTHER_ROOT.uri);

    expect(deps.moveEntry).toHaveBeenCalledWith(main, OTHER_ROOT.uri, "main.ts");
    expect(deps.updateDocumentPaths).toHaveBeenCalledWith([
      { from: main.uri, to: movedUri, title: "main.ts" },
    ]);
    expect(store.getState().clipboard).toBeNull();
    expect(store.getState().notice).toBe('Moved "main.ts".');
  });

  test("does not move an item into the folder it is already in", async () => {
    const deps = makeDeps();
    const main = fileEntry("main.ts");
    const store = await setupChosenFolder(deps, [main]);

    store.getState().cutEntry(main);
    await store.getState().pasteEntry(ROOT.uri);

    expect(deps.moveEntry).not.toHaveBeenCalled();
    expect(store.getState().notice).toBe('"main.ts" is already in this folder.');
    expect(store.getState().clipboard?.mode).toBe("cut");
  });

  test("refuses to paste a folder into itself or a descendant", async () => {
    const deps = makeDeps();
    const src = dirEntry("src");
    const store = await setupChosenFolder(deps, [src]);

    store.getState().copyFolder(ROOT);
    await store.getState().pasteEntry(ROOT.uri);
    expect(store.getState().error).toContain("into itself");
    expect(deps.copyEntry).not.toHaveBeenCalled();

    await store.getState().pasteEntry(src.uri);
    expect(store.getState().error).toContain("into itself");
    expect(deps.copyEntry).not.toHaveBeenCalled();
  });

  test("cutting a workspace root into another root removes the old root from the workspace", async () => {
    const deps = makeDeps();
    jest.mocked(deps.listDirectory).mockImplementation(async (uri) => {
      if (uri === ROOT.uri) return [fileEntry("main.ts")];
      if (uri === OTHER_ROOT.uri) return [];
      return [];
    });
    jest.mocked(deps.pickFolder)
      .mockResolvedValueOnce(ROOT)
      .mockResolvedValueOnce(OTHER_ROOT);
    const store = createWorkspaceExplorerStore(deps);
    await store.getState().chooseFolder();
    await store.getState().chooseFolder();
    const movedUri = `${OTHER_ROOT.uri}/dir/Project`;
    jest.mocked(deps.moveEntry).mockResolvedValue({
      uri: movedUri,
      name: "Project",
      uriMap: {
        [ROOT.uri]: movedUri,
        [`${ROOT.uri}/file/main.ts`]: `${movedUri}/document/main.ts`,
      },
    });

    store.getState().cutFolder(ROOT);
    expect(store.getState().clipboard?.rootFolderUri).toBe(ROOT.uri);

    await store.getState().pasteEntry(OTHER_ROOT.uri);

    expect(deps.moveEntry).toHaveBeenCalledWith(
      { uri: ROOT.uri, name: ROOT.name, isDirectory: true },
      OTHER_ROOT.uri,
      "Project",
    );
    expect(deps.writeFolders).toHaveBeenLastCalledWith([OTHER_ROOT]);
    expect(store.getState().folders).toEqual([OTHER_ROOT]);
    expect(deps.updateDocumentPaths).toHaveBeenCalledWith([
      { from: ROOT.uri, to: movedUri, title: undefined },
      {
        from: `${ROOT.uri}/file/main.ts`,
        to: `${movedUri}/document/main.ts`,
        title: undefined,
      },
    ]);
    expect(store.getState().clipboard).toBeNull();
  });

  test("reports progress while pasting and clears it when finished", async () => {
    const deps = makeDeps();
    const main = fileEntry("main.ts");
    jest.mocked(deps.listDirectory).mockResolvedValue([main]);
    const store = await setupChosenFolder(deps, [main]);
    const pending = deferred<WorkspaceMutationResult>();
    jest.mocked(deps.copyEntry).mockReturnValue(pending.promise);

    store.getState().copyEntry(main);
    const pasting = store.getState().pasteEntry(ROOT.uri);

    expect(store.getState()).toMatchObject({
      busy: true,
      busyTask: {
        kind: "paste",
        message: 'Copying file "main.ts"…',
      },
    });

    pending.resolve({
      uri: `${ROOT.uri}/file/main (1).ts`,
      name: "main (1).ts",
      uriMap: { [main.uri]: `${ROOT.uri}/file/main (1).ts` },
    });
    await pasting;

    expect(store.getState()).toMatchObject({
      busy: false,
      busyTask: null,
      notice: 'Copied "main.ts" as "main (1).ts".',
    });
  });

  test("reports progress while deleting and clears it on failure", async () => {
    const deps = makeDeps();
    const main = fileEntry("main.ts");
    const store = await setupChosenFolder(deps, [main]);
    const pending = deferred<void>();
    jest.mocked(deps.deleteEntry).mockReturnValue(pending.promise);

    const deleting = store.getState().deleteEntry(main);
    expect(store.getState()).toMatchObject({
      busy: true,
      busyTask: {
        kind: "delete",
        message: 'Deleting "main.ts"…',
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    pending.reject(new Error("Locked"));
    await deleting;

    expect(store.getState()).toMatchObject({
      busy: false,
      busyTask: null,
      error: "Locked",
    });
  });

  test("keeps the clipboard and reports errors when a paste fails", async () => {
    const deps = makeDeps();
    const main = fileEntry("main.ts");
    const store = await setupChosenFolder(deps, [main]);
    store.getState().copyEntry(main);
    jest.mocked(deps.copyEntry).mockRejectedValue(new Error("Disk full"));

    await store.getState().pasteEntry(ROOT.uri);

    expect(store.getState()).toMatchObject({
      busy: false,
      error: "Disk full",
      notice: null,
    });
    expect(store.getState().clipboard?.uri).toBe(main.uri);
  });
});

describe("workspace explorer app documents", () => {
  test("loads the built-in app documents folder without persisted folders", async () => {
    const appFile = fileEntry("notes.ts", APP_DOCUMENTS.uri);
    const deps = makeDeps({
      getAppDocumentsFolder: jest.fn(() => APP_DOCUMENTS),
      listDirectory: jest.fn(async (uri) =>
        uri === APP_DOCUMENTS.uri ? [appFile] : [],
      ),
    });
    const store = createWorkspaceExplorerStore(deps);

    await store.getState().initialize();

    expect(store.getState()).toMatchObject({
      folders: [],
      appDocumentsFolder: APP_DOCUMENTS,
      entriesByDir: { [APP_DOCUMENTS.uri]: [appFile] },
      initialized: true,
      initializing: false,
    });
    expect(deps.listDirectory).toHaveBeenCalledWith(APP_DOCUMENTS.uri);
    expect(deps.isFolderAccessible).not.toHaveBeenCalled();
  });

  test("keeps app documents when user folders are removed or closed", async () => {
    const appFile = fileEntry("notes.ts", APP_DOCUMENTS.uri);
    const userFile = fileEntry("main.ts", ROOT.uri);
    const deps = makeDeps({
      getAppDocumentsFolder: jest.fn(() => APP_DOCUMENTS),
      listDirectory: jest.fn(async (uri) => {
        if (uri === APP_DOCUMENTS.uri) return [appFile];
        if (uri === ROOT.uri) return [userFile];
        return [];
      }),
    });
    jest.mocked(deps.pickFolder).mockResolvedValue(ROOT);
    const store = createWorkspaceExplorerStore(deps);

    await store.getState().initialize();
    await store.getState().chooseFolder();
    store.getState().removeFolder(ROOT.uri);

    expect(store.getState()).toMatchObject({
      folders: [],
      appDocumentsFolder: APP_DOCUMENTS,
      entriesByDir: { [APP_DOCUMENTS.uri]: [appFile] },
    });

    store.getState().closeFolder();
    expect(store.getState()).toMatchObject({
      folders: [],
      appDocumentsFolder: APP_DOCUMENTS,
      entriesByDir: { [APP_DOCUMENTS.uri]: [appFile] },
    });
  });

  test("refreshes app documents together with open workspace roots", async () => {
    let appEntries = [fileEntry("first.ts", APP_DOCUMENTS.uri)];
    const deps = makeDeps({
      readFolders: jest.fn(() => [ROOT]),
      getAppDocumentsFolder: jest.fn(() => APP_DOCUMENTS),
      listDirectory: jest.fn(async (uri) => {
        if (uri === APP_DOCUMENTS.uri) return appEntries;
        if (uri === ROOT.uri) return [fileEntry("main.ts", ROOT.uri)];
        return [];
      }),
    });
    const store = createWorkspaceExplorerStore(deps);
    await store.getState().initialize();

    appEntries = [fileEntry("second.ts", APP_DOCUMENTS.uri)];
    await store.getState().refresh();

    expect(store.getState().entriesByDir[APP_DOCUMENTS.uri]).toEqual([
      fileEntry("second.ts", APP_DOCUMENTS.uri),
    ]);
  });

  test("creates files and folders in app documents", async () => {
    const deps = makeDeps({
      getAppDocumentsFolder: jest.fn(() => APP_DOCUMENTS),
      listDirectory: jest.fn(async () => []),
    });
    const store = createWorkspaceExplorerStore(deps);
    await store.getState().initialize();

    await store.getState().createFile(APP_DOCUMENTS.uri, "notes.ts");
    expect(deps.createFile).toHaveBeenCalledWith(APP_DOCUMENTS.uri, "notes.ts");
    expect(store.getState()).toMatchObject({
      busy: false,
      busyTask: null,
      notice: 'Created "notes.ts".',
    });

    await store.getState().createFolder(APP_DOCUMENTS.uri, "drafts");
    expect(deps.createFolder).toHaveBeenCalledWith(APP_DOCUMENTS.uri, "drafts");
    expect(store.getState()).toMatchObject({
      busy: false,
      busyTask: null,
      notice: 'Created folder "drafts".',
    });
  });

  test("renames and deletes entries inside app documents", async () => {
    const appFile = fileEntry("notes.ts", APP_DOCUMENTS.uri);
    const deps = makeDeps({
      getAppDocumentsFolder: jest.fn(() => APP_DOCUMENTS),
      listDirectory: jest.fn(async (uri) =>
        uri === APP_DOCUMENTS.uri ? [appFile] : [],
      ),
    });
    const store = createWorkspaceExplorerStore(deps);
    await store.getState().initialize();

    await store.getState().renameEntry(appFile, "renamed.ts");
    expect(deps.renameEntry).toHaveBeenCalledWith(
      appFile,
      APP_DOCUMENTS.uri,
      "renamed.ts",
    );

    await store.getState().deleteEntry(appFile);
    expect(deps.deleteEntry).toHaveBeenCalledWith(appFile.uri, false, "file");
    expect(deps.detachDocumentsUnder).toHaveBeenCalledWith(appFile.uri);
  });
});

import {
  flattenWorkspaceTree,
  flattenWorkspaceTreeForList,
  WORKSPACE_TREE_ROW_HEIGHTS,
  type WorkspaceTreeInput,
} from "../workspaceTree";
import type { WorkspaceEntry, WorkspaceFolder } from "../workspaceFiles";

const ROOT_URI = "content://tree/primary%3AProject";
const OTHER_ROOT_URI = "content://tree/primary%3AOther";
const ROOT: WorkspaceFolder = { uri: ROOT_URI, name: "Project" };
const OTHER_ROOT: WorkspaceFolder = { uri: OTHER_ROOT_URI, name: "Other" };

function dir(name: string, parent = ROOT_URI, path = name): WorkspaceEntry {
  return { uri: `${parent}/dir/${path}`, name, isDirectory: true };
}

function file(name: string, parent = ROOT_URI): WorkspaceEntry {
  return { uri: `${parent}/file/${name}`, name, isDirectory: false };
}

function makeInput(overrides: Partial<WorkspaceTreeInput> = {}): WorkspaceTreeInput {
  return {
    folders: [ROOT],
    entriesByDir: {},
    expandedDirs: {},
    collapsedRoots: {},
    loadingDirs: {},
    errorByDir: {},
    ...overrides,
  };
}

describe("flattenWorkspaceTree", () => {
  test("returns only root rows without folders or loaded entries", () => {
    expect(flattenWorkspaceTree(makeInput({ folders: [] }))).toEqual([]);
    expect(flattenWorkspaceTree(makeInput())).toEqual([
      { key: `root:${ROOT_URI}`, kind: "root", depth: 0, folder: ROOT },
    ]);
  });

  test("flattens visible entries depth-first and hides collapsed children", () => {
    const src = dir("src", ROOT_URI, "src");
    const utils = dir("utils", src.uri, "src/utils");
    const index = file("index.ts", src.uri);
    const readme = file("README.md");
    const entriesByDir: Record<string, WorkspaceEntry[]> = {
      [ROOT_URI]: [src, readme],
      [src.uri]: [utils, index],
      [utils.uri]: [file("math.ts", utils.uri)],
    };

    expect(flattenWorkspaceTree(makeInput({ entriesByDir }))).toEqual([
      { key: `root:${ROOT_URI}`, kind: "root", depth: 0, folder: ROOT },
      {
        key: `${ROOT_URI}:entry:${src.uri}`,
        kind: "entry",
        depth: 1,
        entry: src,
      },
      {
        key: `${ROOT_URI}:entry:${readme.uri}`,
        kind: "entry",
        depth: 1,
        entry: readme,
      },
    ]);

    expect(
      flattenWorkspaceTree(
        makeInput({ entriesByDir, expandedDirs: { [src.uri]: true } }),
      ),
    ).toEqual([
      { key: `root:${ROOT_URI}`, kind: "root", depth: 0, folder: ROOT },
      {
        key: `${ROOT_URI}:entry:${src.uri}`,
        kind: "entry",
        depth: 1,
        entry: src,
      },
      {
        key: `${ROOT_URI}:entry:${utils.uri}`,
        kind: "entry",
        depth: 2,
        entry: utils,
      },
      {
        key: `${ROOT_URI}:entry:${index.uri}`,
        kind: "entry",
        depth: 2,
        entry: index,
      },
      {
        key: `${ROOT_URI}:entry:${readme.uri}`,
        kind: "entry",
        depth: 1,
        entry: readme,
      },
    ]);

    expect(
      flattenWorkspaceTree(
        makeInput({
          entriesByDir,
          expandedDirs: { [src.uri]: true, [utils.uri]: true },
        }),
      ).map((row) =>
        row.kind === "entry"
          ? [row.depth, row.entry.name]
          : row.kind === "root"
            ? [row.depth, row.folder.name]
            : [row.depth, row.kind],
      ),
    ).toEqual([
      [0, "Project"],
      [1, "src"],
      [2, "utils"],
      [3, "math.ts"],
      [2, "index.ts"],
      [1, "README.md"],
    ]);
  });

  test("shows placeholders for empty folders and errors after the folder row", () => {
    const emptyDir = dir("empty", ROOT_URI, "empty");
    const brokenDir = dir("broken", ROOT_URI, "broken");
    const loadingDir = dir("loading", ROOT_URI, "loading");
    const pendingDir = dir("pending", ROOT_URI, "pending");

    const rows = flattenWorkspaceTree(
      makeInput({
        entriesByDir: {
          [ROOT_URI]: [emptyDir, brokenDir, loadingDir, pendingDir],
          [emptyDir.uri]: [],
          [brokenDir.uri]: [file("hidden.ts", brokenDir.uri)],
        },
        expandedDirs: {
          [emptyDir.uri]: true,
          [brokenDir.uri]: true,
          [loadingDir.uri]: true,
          [pendingDir.uri]: true,
        },
        loadingDirs: { [loadingDir.uri]: true },
        errorByDir: { [brokenDir.uri]: "Permission denied" },
      }),
    );

    expect(rows).toEqual([
      { key: `root:${ROOT_URI}`, kind: "root", depth: 0, folder: ROOT },
      {
        key: `${ROOT_URI}:entry:${emptyDir.uri}`,
        kind: "entry",
        depth: 1,
        entry: emptyDir,
      },
      {
        key: `${ROOT_URI}:empty:${emptyDir.uri}`,
        kind: "empty",
        depth: 2,
        uri: emptyDir.uri,
      },
      {
        key: `${ROOT_URI}:entry:${brokenDir.uri}`,
        kind: "entry",
        depth: 1,
        entry: brokenDir,
      },
      {
        key: `${ROOT_URI}:error:${brokenDir.uri}`,
        kind: "error",
        depth: 2,
        uri: brokenDir.uri,
        message: "Permission denied",
      },
      {
        key: `${ROOT_URI}:entry:${loadingDir.uri}`,
        kind: "entry",
        depth: 1,
        entry: loadingDir,
      },
      {
        key: `${ROOT_URI}:loading:${loadingDir.uri}`,
        kind: "loading",
        depth: 2,
        uri: loadingDir.uri,
      },
      {
        key: `${ROOT_URI}:entry:${pendingDir.uri}`,
        kind: "entry",
        depth: 1,
        entry: pendingDir,
      },
    ]);
  });

  test("renders multiple roots with scoped keys and placeholders", () => {
    const readme = file("README.md");

    const rows = flattenWorkspaceTree(
      makeInput({
        folders: [ROOT, OTHER_ROOT],
        entriesByDir: {
          [ROOT_URI]: [readme],
          [OTHER_ROOT_URI]: [],
        },
      }),
    );

    expect(rows.map((row) => [row.kind, row.depth, row.key])).toEqual([
      ["root", 0, `root:${ROOT_URI}`],
      ["entry", 1, `${ROOT_URI}:entry:${readme.uri}`],
      ["root", 0, `root:${OTHER_ROOT_URI}`],
      ["empty", 1, `${OTHER_ROOT_URI}:empty:${OTHER_ROOT_URI}`],
    ]);
  });

  test("shows root listing errors beneath the root row", () => {
    const rows = flattenWorkspaceTree(
      makeInput({
        errorByDir: { [ROOT_URI]: "Permission denied" },
      }),
    );

    expect(rows).toEqual([
      { key: `root:${ROOT_URI}`, kind: "root", depth: 0, folder: ROOT },
      {
        key: `${ROOT_URI}:error:${ROOT_URI}`,
        kind: "error",
        depth: 1,
        uri: ROOT_URI,
        message: "Permission denied",
      },
    ]);
  });

  test("hides children, placeholders, and errors for collapsed roots", () => {
    const src = dir("src");
    const readme = file("README.md");

    const rows = flattenWorkspaceTree(
      makeInput({
        folders: [ROOT, OTHER_ROOT],
        entriesByDir: {
          [ROOT_URI]: [src, readme],
        },
        collapsedRoots: { [ROOT_URI]: true },
        errorByDir: { [OTHER_ROOT_URI]: "Permission denied" },
      }),
    );

    expect(rows).toEqual([
      { key: `root:${ROOT_URI}`, kind: "root", depth: 0, folder: ROOT },
      { key: `root:${OTHER_ROOT_URI}`, kind: "root", depth: 0, folder: OTHER_ROOT },
      {
        key: `${OTHER_ROOT_URI}:error:${OTHER_ROOT_URI}`,
        kind: "error",
        depth: 1,
        uri: OTHER_ROOT_URI,
        message: "Permission denied",
      },
    ]);
  });
});

describe("flattenWorkspaceTreeForList", () => {
  test("records fixed row heights and ancestor group spans", () => {
    const src = dir("src", ROOT_URI, "src");
    const utils = dir("utils", src.uri, "src/utils");
    const math = file("math.ts", utils.uri);
    const index = file("index.ts", src.uri);
    const readme = file("README.md");
    const rows = flattenWorkspaceTreeForList(
      makeInput({
        entriesByDir: {
          [ROOT_URI]: [src, readme],
          [src.uri]: [utils, index],
          [utils.uri]: [math],
        },
        expandedDirs: { [src.uri]: true, [utils.uri]: true },
      }),
    );

    expect(rows.map((row) => row.height)).toEqual([
      WORKSPACE_TREE_ROW_HEIGHTS.root,
      WORKSPACE_TREE_ROW_HEIGHTS.entry,
      WORKSPACE_TREE_ROW_HEIGHTS.entry,
      WORKSPACE_TREE_ROW_HEIGHTS.entry,
      WORKSPACE_TREE_ROW_HEIGHTS.entry,
      WORKSPACE_TREE_ROW_HEIGHTS.entry,
    ]);

    expect(rows[0].groups).toEqual([]);
    expect(rows[1].groups).toEqual([
      { uri: ROOT_URI, offset: 0, totalHeight: 170 },
    ]);
    expect(rows[2].groups).toEqual([
      { uri: ROOT_URI, offset: 34, totalHeight: 170 },
      { uri: src.uri, offset: 0, totalHeight: 102 },
    ]);
    expect(rows[3].groups).toEqual([
      { uri: ROOT_URI, offset: 68, totalHeight: 170 },
      { uri: src.uri, offset: 34, totalHeight: 102 },
      { uri: utils.uri, offset: 0, totalHeight: 34 },
    ]);
    expect(rows[4].groups).toEqual([
      { uri: ROOT_URI, offset: 102, totalHeight: 170 },
      { uri: src.uri, offset: 68, totalHeight: 102 },
    ]);
    expect(rows[5].groups).toEqual([
      { uri: ROOT_URI, offset: 136, totalHeight: 170 },
    ]);
  });

  test("includes loading, error, and empty rows in their container height", () => {
    const emptyDir = dir("empty", ROOT_URI, "empty");
    const brokenDir = dir("broken", ROOT_URI, "broken");
    const loadingDir = dir("loading", ROOT_URI, "loading");
    const pendingDir = dir("pending", ROOT_URI, "pending");
    const readme = file("README.md");

    const rows = flattenWorkspaceTreeForList(
      makeInput({
        entriesByDir: {
          [ROOT_URI]: [emptyDir, brokenDir, loadingDir, pendingDir, readme],
          [emptyDir.uri]: [],
          [brokenDir.uri]: [file("hidden.ts", brokenDir.uri)],
        },
        expandedDirs: {
          [emptyDir.uri]: true,
          [brokenDir.uri]: true,
          [loadingDir.uri]: true,
          [pendingDir.uri]: true,
        },
        loadingDirs: { [loadingDir.uri]: true },
        errorByDir: { [brokenDir.uri]: "Permission denied" },
      }),
    );

    expect(rows.map((row) => row.kind)).toEqual([
      "root",
      "entry",
      "empty",
      "entry",
      "error",
      "entry",
      "loading",
      "entry",
      "entry",
    ]);
    expect(rows.map((row) => row.height)).toEqual([
      32, 34, 34, 34, 44, 34, 30, 34, 34,
    ]);

    expect(rows[2].groups).toEqual([
      { uri: ROOT_URI, offset: 34, totalHeight: 278 },
      { uri: emptyDir.uri, offset: 0, totalHeight: 34 },
    ]);
    expect(rows[4].groups).toEqual([
      { uri: ROOT_URI, offset: 102, totalHeight: 278 },
      { uri: brokenDir.uri, offset: 0, totalHeight: 44 },
    ]);
    expect(rows[6].groups).toEqual([
      { uri: ROOT_URI, offset: 180, totalHeight: 278 },
      { uri: loadingDir.uri, offset: 0, totalHeight: 30 },
    ]);
    expect(rows[7].groups).toEqual([
      { uri: ROOT_URI, offset: 210, totalHeight: 278 },
    ]);
    expect(rows[8].groups).toEqual([
      { uri: ROOT_URI, offset: 244, totalHeight: 278 },
    ]);
  });

  test("omits hidden descendants for collapsed roots", () => {
    const readme = file("README.md");
    const rows = flattenWorkspaceTreeForList(
      makeInput({
        entriesByDir: { [ROOT_URI]: [readme] },
        collapsedRoots: { [ROOT_URI]: true },
      }),
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].key).toBe(`root:${ROOT_URI}`);
    expect(rows[0].height).toBe(WORKSPACE_TREE_ROW_HEIGHTS.root);
    expect(rows[0].groups).toEqual([]);
  });
});

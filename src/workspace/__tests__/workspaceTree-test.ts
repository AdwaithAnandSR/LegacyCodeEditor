import { flattenWorkspaceTree, type WorkspaceTreeInput } from "../workspaceTree";
import type { WorkspaceEntry } from "../workspaceFiles";

const ROOT = "content://tree/primary%3AProject";

function dir(name: string, parent = ROOT, path = name): WorkspaceEntry {
  return { uri: `${parent}/dir/${path}`, name, isDirectory: true };
}

function file(name: string, parent = ROOT): WorkspaceEntry {
  return { uri: `${parent}/file/${name}`, name, isDirectory: false };
}

function makeInput(overrides: Partial<WorkspaceTreeInput> = {}): WorkspaceTreeInput {
  return {
    rootUri: ROOT,
    entriesByDir: {},
    expandedDirs: {},
    loadingDirs: {},
    errorByDir: {},
    ...overrides,
  };
}

describe("flattenWorkspaceTree", () => {
  test("returns no rows without a root or before the root is loaded", () => {
    expect(flattenWorkspaceTree(makeInput({ rootUri: null }))).toEqual([]);
    expect(flattenWorkspaceTree(makeInput())).toEqual([]);
  });

  test("flattens visible entries depth-first and hides collapsed children", () => {
    const src = dir("src", ROOT, "src");
    const utils = dir("utils", src.uri, "src/utils");
    const index = file("index.ts", src.uri);
    const readme = file("README.md");
    const entriesByDir: Record<string, WorkspaceEntry[]> = {
      [ROOT]: [src, readme],
      [src.uri]: [utils, index],
      [utils.uri]: [file("math.ts", utils.uri)],
    };

    expect(flattenWorkspaceTree(makeInput({ entriesByDir }))).toEqual([
      { key: src.uri, kind: "entry", depth: 0, entry: src },
      { key: readme.uri, kind: "entry", depth: 0, entry: readme },
    ]);

    expect(
      flattenWorkspaceTree(
        makeInput({ entriesByDir, expandedDirs: { [src.uri]: true } }),
      ),
    ).toEqual([
      { key: src.uri, kind: "entry", depth: 0, entry: src },
      { key: utils.uri, kind: "entry", depth: 1, entry: utils },
      { key: index.uri, kind: "entry", depth: 1, entry: index },
      { key: readme.uri, kind: "entry", depth: 0, entry: readme },
    ]);

    expect(
      flattenWorkspaceTree(
        makeInput({
          entriesByDir,
          expandedDirs: { [src.uri]: true, [utils.uri]: true },
        }),
      ).map((row) => [row.depth, row.kind === "entry" ? row.entry.name : row.kind]),
    ).toEqual([
      [0, "src"],
      [1, "utils"],
      [2, "math.ts"],
      [1, "index.ts"],
      [0, "README.md"],
    ]);
  });

  test("shows placeholders for empty folders and errors after the folder row", () => {
    const emptyDir = dir("empty", ROOT, "empty");
    const brokenDir = dir("broken", ROOT, "broken");
    const loadingDir = dir("loading", ROOT, "loading");
    const pendingDir = dir("pending", ROOT, "pending");

    const rows = flattenWorkspaceTree(
      makeInput({
        entriesByDir: {
          [ROOT]: [emptyDir, brokenDir, loadingDir, pendingDir],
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
      { key: emptyDir.uri, kind: "entry", depth: 0, entry: emptyDir },
      { key: `empty:${emptyDir.uri}`, kind: "empty", depth: 1, uri: emptyDir.uri },
      { key: brokenDir.uri, kind: "entry", depth: 0, entry: brokenDir },
      {
        key: `error:${brokenDir.uri}`,
        kind: "error",
        depth: 1,
        uri: brokenDir.uri,
        message: "Permission denied",
      },
      { key: loadingDir.uri, kind: "entry", depth: 0, entry: loadingDir },
      { key: pendingDir.uri, kind: "entry", depth: 0, entry: pendingDir },
    ]);
  });
});

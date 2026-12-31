import type { WorkspaceEntry, WorkspaceFolder } from "./workspaceFiles";

export type WorkspaceTreeRow =
  | { key: string; kind: "root"; depth: 0; folder: WorkspaceFolder }
  | { key: string; kind: "entry"; depth: number; entry: WorkspaceEntry }
  | { key: string; kind: "loading"; depth: number; uri: string }
  | { key: string; kind: "error"; depth: number; uri: string; message: string }
  | { key: string; kind: "empty"; depth: number; uri: string };

export interface WorkspaceTreeInput {
  folders: WorkspaceFolder[];
  entriesByDir: Record<string, WorkspaceEntry[]>;
  expandedDirs: Record<string, boolean>;
  collapsedRoots: Record<string, boolean>;
  loadingDirs: Record<string, boolean>;
  errorByDir: Record<string, string>;
}

/**
 * Flatten lazily loaded directory listings into a linear list of rows for
 * FlatList. Each open workspace folder becomes a root row, followed by its
 * visible descendants. Only expanded folders and roots contribute children,
 * keeping rendering cost proportional to what is visible in the tree.
 */
export function flattenWorkspaceTree({
  folders,
  entriesByDir,
  expandedDirs,
  collapsedRoots,
  loadingDirs,
  errorByDir,
}: WorkspaceTreeInput): WorkspaceTreeRow[] {
  const rows: WorkspaceTreeRow[] = [];

  const walk = (rootUri: string, parentUri: string, depth: number) => {
    const entries = entriesByDir[parentUri];
    if (!entries) return;

    for (const entry of entries) {
      rows.push({
        key: `${rootUri}:entry:${entry.uri}`,
        kind: "entry",
        depth,
        entry,
      });
      if (!entry.isDirectory || expandedDirs[entry.uri] !== true) continue;
      if (loadingDirs[entry.uri] === true) {
        rows.push({
          key: `${rootUri}:loading:${entry.uri}`,
          kind: "loading",
          depth: depth + 1,
          uri: entry.uri,
        });
        continue;
      }

      const error = errorByDir[entry.uri];
      if (error) {
        rows.push({
          key: `${rootUri}:error:${entry.uri}`,
          kind: "error",
          depth: depth + 1,
          uri: entry.uri,
          message: error,
        });
        continue;
      }

      const children = entriesByDir[entry.uri];
      if (!children) continue;
      if (children.length === 0) {
        rows.push({
          key: `${rootUri}:empty:${entry.uri}`,
          kind: "empty",
          depth: depth + 1,
          uri: entry.uri,
        });
        continue;
      }
      walk(rootUri, entry.uri, depth + 1);
    }
  };

  for (const folder of folders) {
    rows.push({
      key: `root:${folder.uri}`,
      kind: "root",
      depth: 0,
      folder,
    });
    if (collapsedRoots[folder.uri] === true) continue;

    const rootError = errorByDir[folder.uri];
    if (rootError) {
      rows.push({
        key: `${folder.uri}:error:${folder.uri}`,
        kind: "error",
        depth: 1,
        uri: folder.uri,
        message: rootError,
      });
      continue;
    }

    const entries = entriesByDir[folder.uri];
    if (!entries) continue;
    if (entries.length === 0) {
      rows.push({
        key: `${folder.uri}:empty:${folder.uri}`,
        kind: "empty",
        depth: 1,
        uri: folder.uri,
      });
      continue;
    }
    walk(folder.uri, folder.uri, 1);
  }

  return rows;
}

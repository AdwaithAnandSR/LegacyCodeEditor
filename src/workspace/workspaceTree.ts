import type { WorkspaceEntry } from "./workspaceFiles";

export type WorkspaceTreeRow =
  | { key: string; kind: "entry"; depth: number; entry: WorkspaceEntry }
  | { key: string; kind: "error"; depth: number; uri: string; message: string }
  | { key: string; kind: "empty"; depth: number; uri: string };

export interface WorkspaceTreeInput {
  rootUri: string | null;
  entriesByDir: Record<string, WorkspaceEntry[]>;
  expandedDirs: Record<string, boolean>;
  loadingDirs: Record<string, boolean>;
  errorByDir: Record<string, string>;
}

/**
 * Flatten lazily loaded directory listings into a linear list of rows for
 * FlatList. Only expanded folders contribute children, keeping rendering cost
 * proportional to what is visible in the tree.
 */
export function flattenWorkspaceTree({
  rootUri,
  entriesByDir,
  expandedDirs,
  loadingDirs,
  errorByDir,
}: WorkspaceTreeInput): WorkspaceTreeRow[] {
  if (!rootUri) return [];

  const rows: WorkspaceTreeRow[] = [];

  const walk = (parentUri: string, depth: number) => {
    const entries = entriesByDir[parentUri];
    if (!entries) return;

    for (const entry of entries) {
      rows.push({ key: entry.uri, kind: "entry", depth, entry });
      if (!entry.isDirectory || expandedDirs[entry.uri] !== true) continue;
      if (loadingDirs[entry.uri] === true) continue;

      const error = errorByDir[entry.uri];
      if (error) {
        rows.push({
          key: `error:${entry.uri}`,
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
          key: `empty:${entry.uri}`,
          kind: "empty",
          depth: depth + 1,
          uri: entry.uri,
        });
        continue;
      }
      walk(entry.uri, depth + 1);
    }
  };

  walk(rootUri, 0);
  return rows;
}

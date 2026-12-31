import { PixelRatio } from "react-native";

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

// Keep every row the same fixed height so FlashList's index-based layout stays
// aligned when rows are inserted or removed during folder toggles. Snap the
// height to the device pixel grid because FlashList measures rounded values;
// otherwise its layout drifts from these offsets by 1-3px across many rows.
const WORKSPACE_TREE_ROW_HEIGHT = PixelRatio.roundToNearestPixel(34);

export const WORKSPACE_TREE_ROW_HEIGHTS = {
  root: WORKSPACE_TREE_ROW_HEIGHT,
  entry: WORKSPACE_TREE_ROW_HEIGHT,
  loading: WORKSPACE_TREE_ROW_HEIGHT,
  error: WORKSPACE_TREE_ROW_HEIGHT,
  empty: WORKSPACE_TREE_ROW_HEIGHT,
} as const;

export interface WorkspaceTreeRowGroup {
  /** Folder/root URI whose child block contains this row. */
  uri: string;
  /** Distance from the first child row of the group to this row. */
  offset: number;
  /** Full height of all child rows in the group. */
  totalHeight: number;
}

export type VirtualizedWorkspaceTreeRow = WorkspaceTreeRow & {
  height: number;
  groups: WorkspaceTreeRowGroup[];
};

interface DraftTreeRow {
  row: WorkspaceTreeRow;
  height: number;
  ancestorUris: string[];
}

interface ContainerRange {
  start: number;
  end: number;
}

/**
 * Flatten the tree for a virtualized FlashList while recording each container's
 * full child span. Fixed row heights let a folder expand/collapse animate the
 * whole child block by clipping every row against one shared progress value.
 */
export function flattenWorkspaceTreeForList({
  folders,
  entriesByDir,
  expandedDirs,
  collapsedRoots,
  loadingDirs,
  errorByDir,
}: WorkspaceTreeInput): VirtualizedWorkspaceTreeRow[] {
  const drafts: DraftTreeRow[] = [];
  const ranges = new Map<string, ContainerRange>();

  const pushRow = (row: WorkspaceTreeRow, ancestorUris: string[]) => {
    drafts.push({
      row,
      height: WORKSPACE_TREE_ROW_HEIGHTS[row.kind],
      ancestorUris,
    });
  };

  const walk = (
    rootUri: string,
    parentUri: string,
    depth: number,
    ancestorUris: string[],
  ) => {
    const entries = entriesByDir[parentUri];
    if (!entries) return;

    for (const entry of entries) {
      pushRow(
        {
          key: `${rootUri}:entry:${entry.uri}`,
          kind: "entry",
          depth,
          entry,
        },
        ancestorUris,
      );
      if (!entry.isDirectory || expandedDirs[entry.uri] !== true) continue;

      const groupAncestors = [...ancestorUris, entry.uri];
      const start = drafts.length;
      if (loadingDirs[entry.uri] === true) {
        pushRow(
          {
            key: `${rootUri}:loading:${entry.uri}`,
            kind: "loading",
            depth: depth + 1,
            uri: entry.uri,
          },
          groupAncestors,
        );
      } else {
        const error = errorByDir[entry.uri];
        if (error) {
          pushRow(
            {
              key: `${rootUri}:error:${entry.uri}`,
              kind: "error",
              depth: depth + 1,
              uri: entry.uri,
              message: error,
            },
            groupAncestors,
          );
        } else {
          const children = entriesByDir[entry.uri];
          if (children) {
            if (children.length === 0) {
              pushRow(
                {
                  key: `${rootUri}:empty:${entry.uri}`,
                  kind: "empty",
                  depth: depth + 1,
                  uri: entry.uri,
                },
                groupAncestors,
              );
            } else {
              walk(rootUri, entry.uri, depth + 1, groupAncestors);
            }
          }
        }
      }
      ranges.set(entry.uri, { start, end: drafts.length });
    }
  };

  for (const folder of folders) {
    pushRow(
      {
        key: `root:${folder.uri}`,
        kind: "root",
        depth: 0,
        folder,
      },
      [],
    );
    if (collapsedRoots[folder.uri] === true) continue;

    const groupAncestors = [folder.uri];
    const start = drafts.length;
    const rootError = errorByDir[folder.uri];
    if (rootError) {
      pushRow(
        {
          key: `${folder.uri}:error:${folder.uri}`,
          kind: "error",
          depth: 1,
          uri: folder.uri,
          message: rootError,
        },
        groupAncestors,
      );
    } else {
      const entries = entriesByDir[folder.uri];
      if (entries) {
        if (entries.length === 0) {
          pushRow(
            {
              key: `${folder.uri}:empty:${folder.uri}`,
              kind: "empty",
              depth: 1,
              uri: folder.uri,
            },
            groupAncestors,
          );
        } else {
          walk(folder.uri, folder.uri, 1, groupAncestors);
        }
      }
    }
    ranges.set(folder.uri, { start, end: drafts.length });
  }

  const offsets: number[] = new Array(drafts.length + 1);
  offsets[0] = 0;
  for (let index = 0; index < drafts.length; index += 1) {
    offsets[index + 1] = offsets[index] + drafts[index].height;
  }

  return drafts.map(({ row, height, ancestorUris }, index) => ({
    ...row,
    height,
    groups: ancestorUris.map((uri) => {
      const range = ranges.get(uri);
      const start = range?.start ?? index;
      const end = range?.end ?? index;
      return {
        uri,
        offset: offsets[index] - offsets[start],
        totalHeight: offsets[end] - offsets[start],
      };
    }),
  }));
}

/**
 * Flatten lazily loaded directory listings into a linear list of rows for
 * FlashList. Each open workspace folder becomes a root row, followed by its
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

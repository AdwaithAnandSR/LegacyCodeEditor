import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { getErrorMessage } from "./fileService";
import {
  isWorkspaceFolderAccessible,
  listWorkspaceDirectory,
  pickWorkspaceFolder,
  type WorkspaceEntry,
  type WorkspaceFolder,
} from "./workspaceFiles";
import {
  clearWorkspaceFolder,
  readWorkspaceFolder,
  writeWorkspaceFolder,
} from "./workspaceFolderStorage";

export interface WorkspaceExplorerDependencies {
  pickFolder: () => Promise<WorkspaceFolder | null>;
  listDirectory: (uri: string) => Promise<WorkspaceEntry[]>;
  isFolderAccessible: (uri: string) => boolean;
  readFolder: () => WorkspaceFolder | null;
  writeFolder: (folder: WorkspaceFolder) => void;
  clearFolder: () => void;
}

export interface WorkspaceExplorerState {
  folder: WorkspaceFolder | null;
  entriesByDir: Record<string, WorkspaceEntry[]>;
  expandedDirs: Record<string, boolean>;
  loadingDirs: Record<string, boolean>;
  errorByDir: Record<string, string>;
  initialized: boolean;
  initializing: boolean;
  busy: boolean;
  refreshing: boolean;
  error: string | null;
  notice: string | null;

  initialize: () => Promise<void>;
  chooseFolder: () => Promise<void>;
  toggleDirectory: (uri: string) => Promise<void>;
  reloadDirectory: (uri: string) => Promise<void>;
  refresh: () => Promise<void>;
  closeFolder: () => void;
  clearError: () => void;
}

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

const defaultDependencies: WorkspaceExplorerDependencies = {
  pickFolder: pickWorkspaceFolder,
  listDirectory: listWorkspaceDirectory,
  isFolderAccessible: isWorkspaceFolderAccessible,
  readFolder: () => {
    const persisted = readWorkspaceFolder();
    return persisted ? { uri: persisted.uri, name: persisted.name } : null;
  },
  writeFolder: (folder) => writeWorkspaceFolder(folder),
  clearFolder: clearWorkspaceFolder,
};

export function createWorkspaceExplorerStore(
  deps: WorkspaceExplorerDependencies = defaultDependencies,
): StoreApi<WorkspaceExplorerState> {
  /** Incremented whenever the active folder changes so stale async work is dropped. */
  let folderSession = 0;
  /** Incremented when folder picking is superseded (for example by closing the folder). */
  let pickOperation = 0;

  return createStore<WorkspaceExplorerState>((set, get) => {
    const loadDirectory = async (
      uri: string,
      options: { expand: boolean; fallback: string },
    ) => {
      const session = folderSession;
      set((state) => ({
        expandedDirs: options.expand
          ? { ...state.expandedDirs, [uri]: true }
          : state.expandedDirs,
        loadingDirs: { ...state.loadingDirs, [uri]: true },
        errorByDir: omitKey(state.errorByDir, uri),
      }));

      try {
        const entries = await deps.listDirectory(uri);
        if (session !== folderSession) return;
        set((state) => ({
          entriesByDir: { ...state.entriesByDir, [uri]: entries },
          loadingDirs: omitKey(state.loadingDirs, uri),
          errorByDir: omitKey(state.errorByDir, uri),
        }));
      } catch (error) {
        if (session !== folderSession) return;
        set((state) => ({
          loadingDirs: omitKey(state.loadingDirs, uri),
          errorByDir: {
            ...state.errorByDir,
            [uri]: getErrorMessage(error, options.fallback),
          },
        }));
      }
    };

    return {
      folder: null,
      entriesByDir: {},
      expandedDirs: {},
      loadingDirs: {},
      errorByDir: {},
      initialized: false,
      initializing: false,
      busy: false,
      refreshing: false,
      error: null,
      notice: null,

      initialize: async () => {
        if (get().initialized) return;
        set({ initialized: true, error: null, notice: null });

        const persisted = deps.readFolder();
        if (!persisted) return;

        const session = folderSession;
        set({ initializing: true });
        if (!deps.isFolderAccessible(persisted.uri)) {
          if (session !== folderSession) return;
          deps.clearFolder();
          set({
            initializing: false,
            notice:
              "Folder access is no longer available. Open the folder again to continue.",
          });
          return;
        }

        try {
          const entries = await deps.listDirectory(persisted.uri);
          if (session !== folderSession) return;
          set({
            folder: persisted,
            entriesByDir: { [persisted.uri]: entries },
            expandedDirs: {},
            loadingDirs: {},
            errorByDir: {},
            initializing: false,
          });
        } catch (error) {
          if (session !== folderSession) return;
          deps.clearFolder();
          set({
            initializing: false,
            notice: `Could not restore the folder: ${getErrorMessage(
              error,
              "unknown error",
            )}`,
          });
        }
      },

      chooseFolder: async () => {
        if (get().busy || get().initializing) return;
        const request = ++pickOperation;
        set({ busy: true, error: null, notice: null });

        try {
          const picked = await deps.pickFolder();
          if (request !== pickOperation) return;
          if (!picked) {
            set({ busy: false });
            return;
          }

          const entries = await deps.listDirectory(picked.uri);
          if (request !== pickOperation) return;

          folderSession += 1;
          deps.writeFolder(picked);
          set({
            folder: picked,
            entriesByDir: { [picked.uri]: entries },
            expandedDirs: {},
            loadingDirs: {},
            errorByDir: {},
            initialized: true,
            busy: false,
            refreshing: false,
            error: null,
            notice: null,
          });
        } catch (error) {
          if (request !== pickOperation) return;
          set({
            busy: false,
            error: getErrorMessage(error, "Could not open the folder."),
          });
        }
      },

      toggleDirectory: async (uri) => {
        const state = get();
        if (!state.folder || state.loadingDirs[uri]) return;

        if (state.expandedDirs[uri]) {
          set({ expandedDirs: omitKey(state.expandedDirs, uri) });
          return;
        }

        if (Object.prototype.hasOwnProperty.call(state.entriesByDir, uri)) {
          set({
            expandedDirs: { ...state.expandedDirs, [uri]: true },
            errorByDir: omitKey(state.errorByDir, uri),
          });
          return;
        }

        await loadDirectory(uri, {
          expand: true,
          fallback: "Could not read folder.",
        });
      },

      reloadDirectory: async (uri) => {
        const state = get();
        if (!state.folder || state.loadingDirs[uri]) return;
        await loadDirectory(uri, {
          expand: true,
          fallback: "Could not read folder.",
        });
      },

      refresh: async () => {
        const state = get();
        if (!state.folder || state.refreshing || state.busy) return;

        const session = folderSession;
        const folderUri = state.folder.uri;
        const previouslyExpanded = state.expandedDirs;
        set({ refreshing: true, error: null });

        try {
          const rootEntries = await deps.listDirectory(folderUri);
          if (session !== folderSession) return;

          const entriesByDir: Record<string, WorkspaceEntry[]> = {
            [folderUri]: rootEntries,
          };
          const expandedDirs: Record<string, boolean> = {};
          const errorByDir: Record<string, string> = {};

          const loadExpanded = async (entries: WorkspaceEntry[]): Promise<void> => {
            const directories = entries.filter(
              (entry) =>
                entry.isDirectory && previouslyExpanded[entry.uri] === true,
            );
            await Promise.all(
              directories.map(async (directory) => {
                try {
                  const children = await deps.listDirectory(directory.uri);
                  if (session !== folderSession) return;
                  entriesByDir[directory.uri] = children;
                  expandedDirs[directory.uri] = true;
                  await loadExpanded(children);
                } catch (error) {
                  if (session !== folderSession) return;
                  expandedDirs[directory.uri] = true;
                  errorByDir[directory.uri] = getErrorMessage(
                    error,
                    "Could not read folder.",
                  );
                }
              }),
            );
          };

          await loadExpanded(rootEntries);
          if (session !== folderSession) return;

          set({
            entriesByDir,
            expandedDirs,
            errorByDir,
            loadingDirs: {},
            refreshing: false,
          });
        } catch (error) {
          if (session !== folderSession) return;
          set({
            refreshing: false,
            error: getErrorMessage(error, "Could not refresh the folder."),
          });
        }
      },

      closeFolder: () => {
        pickOperation += 1;
        folderSession += 1;
        deps.clearFolder();
        set({
          folder: null,
          entriesByDir: {},
          expandedDirs: {},
          loadingDirs: {},
          errorByDir: {},
          initializing: false,
          busy: false,
          refreshing: false,
          error: null,
          notice: null,
        });
      },

      clearError: () => set({ error: null }),
    };
  });
}

export const workspaceExplorerStore = createWorkspaceExplorerStore();

export function useWorkspaceExplorerStore<T>(
  selector: (state: WorkspaceExplorerState) => T,
): T {
  return useStore(workspaceExplorerStore, selector);
}

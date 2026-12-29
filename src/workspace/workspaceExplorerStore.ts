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
  clearWorkspaceFolders,
  readWorkspaceFolders,
  writeWorkspaceFolders,
} from "./workspaceFolderStorage";

export interface WorkspaceExplorerDependencies {
  pickFolder: () => Promise<WorkspaceFolder | null>;
  listDirectory: (uri: string) => Promise<WorkspaceEntry[]>;
  isFolderAccessible: (uri: string) => boolean;
  readFolders: () => WorkspaceFolder[];
  writeFolders: (folders: WorkspaceFolder[]) => void;
  clearFolders: () => void;
}

export interface WorkspaceExplorerState {
  folders: WorkspaceFolder[];
  entriesByDir: Record<string, WorkspaceEntry[]>;
  expandedDirs: Record<string, boolean>;
  collapsedRoots: Record<string, boolean>;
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
  removeFolder: (uri: string) => void;
  toggleRoot: (uri: string) => void;
  toggleDirectory: (uri: string) => Promise<void>;
  reloadDirectory: (uri: string) => Promise<void>;
  refresh: () => Promise<void>;
  closeFolder: () => void;
  clearError: () => void;
  clearNotice: () => void;
}

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function isWithinFolder(uri: string, folderUri: string): boolean {
  if (uri === folderUri) return true;
  const prefix = folderUri.endsWith("/") ? folderUri : `${folderUri}/`;
  return uri.startsWith(prefix);
}

function hasFolderForUri(folders: WorkspaceFolder[], uri: string): boolean {
  return folders.some((folder) => isWithinFolder(uri, folder.uri));
}

function pruneFolderEntries<T>(
  record: Record<string, T>,
  removedUri: string,
  remainingFolders: WorkspaceFolder[],
): Record<string, T> {
  let changed = false;
  const next: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) {
    if (
      isWithinFolder(key, removedUri) &&
      !hasFolderForUri(remainingFolders, key)
    ) {
      changed = true;
      continue;
    }
    next[key] = value;
  }
  return changed ? next : record;
}

const defaultDependencies: WorkspaceExplorerDependencies = {
  pickFolder: pickWorkspaceFolder,
  listDirectory: listWorkspaceDirectory,
  isFolderAccessible: isWorkspaceFolderAccessible,
  readFolders: () => readWorkspaceFolders(),
  writeFolders: (folders) => writeWorkspaceFolders(folders),
  clearFolders: () => clearWorkspaceFolders(),
};

export function createWorkspaceExplorerStore(
  deps: WorkspaceExplorerDependencies = defaultDependencies,
): StoreApi<WorkspaceExplorerState> {
  /** Incremented when initialization is superseded (for example by closing all folders). */
  let initOperation = 0;
  /** Incremented when folder picking is superseded (for example by closing all folders). */
  let pickOperation = 0;
  /** Incremented when a refresh is superseded (for example by closing all folders). */
  let refreshOperation = 0;
  let directoryRequest = 0;
  const activeDirectoryRequests = new Map<string, number>();

  return createStore<WorkspaceExplorerState>((set, get) => {
    const loadDirectory = async (
      uri: string,
      options: { expand: boolean; fallback: string },
    ) => {
      if (!hasFolderForUri(get().folders, uri)) return;

      const request = ++directoryRequest;
      activeDirectoryRequests.set(uri, request);
      set((state) => ({
        expandedDirs: options.expand
          ? { ...state.expandedDirs, [uri]: true }
          : state.expandedDirs,
        loadingDirs: { ...state.loadingDirs, [uri]: true },
        errorByDir: omitKey(state.errorByDir, uri),
      }));

      try {
        const entries = await deps.listDirectory(uri);
        if (activeDirectoryRequests.get(uri) !== request) return;
        activeDirectoryRequests.delete(uri);
        if (!hasFolderForUri(get().folders, uri)) return;
        set((state) => ({
          entriesByDir: { ...state.entriesByDir, [uri]: entries },
          loadingDirs: omitKey(state.loadingDirs, uri),
          errorByDir: omitKey(state.errorByDir, uri),
        }));
      } catch (error) {
        if (activeDirectoryRequests.get(uri) !== request) return;
        activeDirectoryRequests.delete(uri);
        if (!hasFolderForUri(get().folders, uri)) return;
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
      folders: [],
      entriesByDir: {},
      expandedDirs: {},
      collapsedRoots: {},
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

        const persisted = deps.readFolders();
        if (persisted.length === 0) return;

        const request = ++initOperation;
        set({ initializing: true });

        const accessible = persisted.filter((folder) =>
          deps.isFolderAccessible(folder.uri),
        );
        const inaccessibleCount = persisted.length - accessible.length;
        const results = await Promise.all(
          accessible.map(async (folder) => {
            try {
              const entries = await deps.listDirectory(folder.uri);
              return { folder, entries, error: null as string | null };
            } catch (error) {
              return {
                folder,
                entries: null,
                error: getErrorMessage(error, "unknown error"),
              };
            }
          }),
        );
        if (request !== initOperation) return;

        const restored: WorkspaceFolder[] = [];
        const entriesByDir: Record<string, WorkspaceEntry[]> = {};
        const failedMessages: string[] = [];
        for (const result of results) {
          if (result.entries) {
            restored.push(result.folder);
            entriesByDir[result.folder.uri] = result.entries;
          } else {
            failedMessages.push(result.error ?? "unknown error");
          }
        }

        const droppedCount = persisted.length - restored.length;
        if (restored.length === 0) {
          deps.clearFolders();
          let notice: string;
          if (failedMessages.length > 0) {
            const noun = persisted.length === 1 ? "folder" : "folders";
            notice = `Could not restore the ${noun}: ${failedMessages[0]}`;
          } else {
            notice =
              "Folder access is no longer available. Open the folder again to continue.";
          }
          set({
            folders: [],
            entriesByDir: {},
            expandedDirs: {},
            collapsedRoots: {},
            loadingDirs: {},
            errorByDir: {},
            initializing: false,
            notice,
          });
          return;
        }

        let notice: string | null = null;
        if (droppedCount > 0) {
          deps.writeFolders(restored);
          if (failedMessages.length > 0) {
            const label =
              failedMessages.length === 1
                ? "1 folder"
                : `${failedMessages.length} folders`;
            notice = `Could not restore ${label}: ${failedMessages[0]}`;
          } else if (inaccessibleCount > 0) {
            const label =
              inaccessibleCount === 1
                ? "1 folder is"
                : `${inaccessibleCount} folders are`;
            notice = `${label} no longer available. Open ${
              inaccessibleCount === 1 ? "it" : "them"
            } again to continue.`;
          }
        }

        set({
          folders: restored,
          entriesByDir,
          expandedDirs: {},
          collapsedRoots: {},
          loadingDirs: {},
          errorByDir: {},
          initializing: false,
          notice,
        });
      },

      chooseFolder: async () => {
        if (get().busy || get().initializing || get().refreshing) return;
        const request = ++pickOperation;
        set({ busy: true, error: null, notice: null });

        try {
          const picked = await deps.pickFolder();
          if (request !== pickOperation) return;
          if (!picked) {
            set({ busy: false });
            return;
          }

          if (get().folders.some((folder) => folder.uri === picked.uri)) {
            set({ busy: false, notice: "That folder is already open." });
            return;
          }

          const entries = await deps.listDirectory(picked.uri);
          if (request !== pickOperation) return;

          const state = get();
          if (state.folders.some((folder) => folder.uri === picked.uri)) {
            set({ busy: false, notice: "That folder is already open." });
            return;
          }

          const folders = [...state.folders, picked];
          deps.writeFolders(folders);
          set({
            folders,
            entriesByDir: { ...state.entriesByDir, [picked.uri]: entries },
            expandedDirs: state.expandedDirs,
            collapsedRoots: omitKey(state.collapsedRoots, picked.uri),
            loadingDirs: omitKey(state.loadingDirs, picked.uri),
            errorByDir: omitKey(state.errorByDir, picked.uri),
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

      removeFolder: (uri) => {
        const state = get();
        if (state.busy || state.refreshing || state.initializing) return;
        if (!state.folders.some((folder) => folder.uri === uri)) return;

        const folders = state.folders.filter((folder) => folder.uri !== uri);
        for (const key of Array.from(activeDirectoryRequests.keys())) {
          if (isWithinFolder(key, uri) && !hasFolderForUri(folders, key)) {
            activeDirectoryRequests.delete(key);
          }
        }

        const entriesByDir = pruneFolderEntries(
          state.entriesByDir,
          uri,
          folders,
        );
        const expandedDirs = pruneFolderEntries(
          state.expandedDirs,
          uri,
          folders,
        );
        const loadingDirs = pruneFolderEntries(
          state.loadingDirs,
          uri,
          folders,
        );
        const errorByDir = pruneFolderEntries(state.errorByDir, uri, folders);
        const collapsedRoots = omitKey(state.collapsedRoots, uri);

        if (folders.length === 0) {
          pickOperation += 1;
          initOperation += 1;
          refreshOperation += 1;
          deps.clearFolders();
        } else {
          deps.writeFolders(folders);
        }

        set({
          folders,
          entriesByDir,
          expandedDirs,
          collapsedRoots,
          loadingDirs,
          errorByDir,
          error: null,
          notice: null,
        });
      },

      toggleRoot: (uri) => {
        const state = get();
        if (!state.folders.some((folder) => folder.uri === uri)) return;
        if (state.collapsedRoots[uri]) {
          set({ collapsedRoots: omitKey(state.collapsedRoots, uri) });
          return;
        }
        set({ collapsedRoots: { ...state.collapsedRoots, [uri]: true } });
      },

      toggleDirectory: async (uri) => {
        const state = get();
        if (state.folders.length === 0 || state.loadingDirs[uri]) return;
        if (!hasFolderForUri(state.folders, uri)) return;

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
        if (state.folders.length === 0 || state.loadingDirs[uri]) return;
        if (!hasFolderForUri(state.folders, uri)) return;
        await loadDirectory(uri, {
          expand: true,
          fallback: "Could not read folder.",
        });
      },

      refresh: async () => {
        const state = get();
        if (
          state.folders.length === 0 ||
          state.refreshing ||
          state.busy ||
          state.initializing
        ) {
          return;
        }

        const request = ++refreshOperation;
        const roots = state.folders;
        const previouslyExpanded = state.expandedDirs;
        set({ refreshing: true, error: null });

        try {
          const rootListings = await Promise.all(
            roots.map(async (folder) => {
              const entries = await deps.listDirectory(folder.uri);
              return { folder, entries };
            }),
          );
          if (request !== refreshOperation) return;

          const entriesByDir: Record<string, WorkspaceEntry[]> = {};
          const expandedDirs: Record<string, boolean> = {};
          const errorByDir: Record<string, string> = {};
          for (const { folder, entries } of rootListings) {
            entriesByDir[folder.uri] = entries;
          }

          const loadExpanded = async (entries: WorkspaceEntry[]): Promise<void> => {
            const directories = entries.filter(
              (entry) =>
                entry.isDirectory && previouslyExpanded[entry.uri] === true,
            );
            await Promise.all(
              directories.map(async (directory) => {
                try {
                  const children = await deps.listDirectory(directory.uri);
                  if (request !== refreshOperation) return;
                  entriesByDir[directory.uri] = children;
                  expandedDirs[directory.uri] = true;
                  await loadExpanded(children);
                } catch (error) {
                  if (request !== refreshOperation) return;
                  expandedDirs[directory.uri] = true;
                  errorByDir[directory.uri] = getErrorMessage(
                    error,
                    "Could not read folder.",
                  );
                }
              }),
            );
          };

          await Promise.all(
            rootListings.map(({ entries }) => loadExpanded(entries)),
          );
          if (request !== refreshOperation) return;

          set({
            entriesByDir,
            expandedDirs,
            errorByDir,
            loadingDirs: {},
            refreshing: false,
          });
        } catch (error) {
          if (request !== refreshOperation) return;
          set({
            refreshing: false,
            error: getErrorMessage(error, "Could not refresh the folders."),
          });
        }
      },

      closeFolder: () => {
        pickOperation += 1;
        initOperation += 1;
        refreshOperation += 1;
        activeDirectoryRequests.clear();
        deps.clearFolders();
        set({
          folders: [],
          entriesByDir: {},
          expandedDirs: {},
          collapsedRoots: {},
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
      clearNotice: () => set({ notice: null }),
    };
  });
}

export const workspaceExplorerStore = createWorkspaceExplorerStore();

export function useWorkspaceExplorerStore<T>(
  selector: (state: WorkspaceExplorerState) => T,
): T {
  return useStore(workspaceExplorerStore, selector);
}

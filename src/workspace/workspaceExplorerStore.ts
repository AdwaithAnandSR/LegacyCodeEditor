import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { documentStore, type DocumentPathChange } from "./documentStore";
import { getAppDocumentsFolder, getErrorMessage } from "./fileService";
import {
  copyWorkspaceEntry,
  createWorkspaceDirectory,
  createWorkspaceFile,
  deleteWorkspaceEntry,
  insertWorkspaceFiles,
  isWorkspaceFolderAccessible,
  isWorkspaceUriWithin,
  listWorkspaceDirectory,
  moveWorkspaceEntry,
  pickWorkspaceFiles,
  pickWorkspaceFolder,
  renameWorkspaceEntry,
  uniqueWorkspaceEntryName,
  validateEntryName,
  type PickedWorkspaceFile,
  type WorkspaceEntry,
  type WorkspaceFolder,
  type WorkspaceMutationResult,
} from "./workspaceFiles";
import {
  clearWorkspaceFolders,
  readWorkspaceFolders,
  writeWorkspaceFolders,
} from "./workspaceFolderStorage";

export interface WorkspaceClipboardEntry {
  mode: "copy" | "cut";
  uri: string;
  name: string;
  isDirectory: boolean;
  /** Set when the clipped item is an open workspace root folder. */
  rootFolderUri?: string;
}

export type WorkspaceBusyKind =
  | "choose-folder"
  | "rename"
  | "delete"
  | "create"
  | "insert"
  | "paste";

export interface WorkspaceBusyTask {
  kind: WorkspaceBusyKind;
  message: string;
}

export interface WorkspaceExplorerDependencies {
  pickFolder: () => Promise<WorkspaceFolder | null>;
  listDirectory: (uri: string) => Promise<WorkspaceEntry[]>;
  isFolderAccessible: (uri: string) => boolean;
  readFolders: () => WorkspaceFolder[];
  writeFolders: (folders: WorkspaceFolder[]) => void;
  clearFolders: () => void;
  getAppDocumentsFolder: () => WorkspaceFolder | null;
  pickFiles: () => Promise<PickedWorkspaceFile[]>;
  createFile: (
    directoryUri: string,
    name: string,
  ) => Promise<WorkspaceMutationResult>;
  createFolder: (
    directoryUri: string,
    name: string,
  ) => Promise<WorkspaceMutationResult>;
  copyEntry: (
    source: WorkspaceEntry,
    destinationDirectoryUri: string,
    destinationName: string,
  ) => Promise<WorkspaceMutationResult>;
  moveEntry: (
    source: WorkspaceEntry,
    destinationDirectoryUri: string,
    destinationName: string,
  ) => Promise<WorkspaceMutationResult>;
  renameEntry: (
    source: WorkspaceEntry,
    parentDirectoryUri: string,
    newName: string,
  ) => Promise<WorkspaceMutationResult>;
  deleteEntry: (
    uri: string,
    isDirectory: boolean,
    label?: string,
  ) => Promise<void>;
  insertFiles: (
    destinationDirectoryUri: string,
    files: PickedWorkspaceFile[],
  ) => Promise<WorkspaceMutationResult[]>;
  updateDocumentPaths: (changes: DocumentPathChange[]) => void;
  detachDocumentsUnder: (uri: string) => void;
}

export interface WorkspaceExplorerState {
  folders: WorkspaceFolder[];
  appDocumentsFolder: WorkspaceFolder | null;
  entriesByDir: Record<string, WorkspaceEntry[]>;
  expandedDirs: Record<string, boolean>;
  collapsedRoots: Record<string, boolean>;
  loadingDirs: Record<string, boolean>;
  errorByDir: Record<string, string>;
  clipboard: WorkspaceClipboardEntry | null;
  initialized: boolean;
  initializing: boolean;
  busy: boolean;
  busyTask: WorkspaceBusyTask | null;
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
  renameFolder: (uri: string, newName: string) => void;
  renameEntry: (entry: WorkspaceEntry, newName: string) => Promise<void>;
  deleteEntry: (entry: WorkspaceEntry) => Promise<void>;
  createFile: (directoryUri: string, name: string) => Promise<void>;
  createFolder: (directoryUri: string, name: string) => Promise<void>;
  insertFiles: (directoryUri: string) => Promise<void>;
  copyEntry: (entry: WorkspaceEntry) => void;
  cutEntry: (entry: WorkspaceEntry) => void;
  copyFolder: (folder: WorkspaceFolder) => void;
  cutFolder: (folder: WorkspaceFolder) => void;
  pasteEntry: (directoryUri: string) => Promise<void>;
  clearClipboard: () => void;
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
  return isWorkspaceUriWithin(uri, folderUri);
}

/** Let React paint the busy state before synchronous filesystem work starts. */
function yieldToUi(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function hasFolderForUri(folders: WorkspaceFolder[], uri: string): boolean {
  return folders.some((folder) => isWithinFolder(uri, folder.uri));
}

function hasAvailableFolder(
  state: Pick<WorkspaceExplorerState, "folders" | "appDocumentsFolder">,
  uri: string,
): boolean {
  if (hasFolderForUri(state.folders, uri)) return true;
  return (
    state.appDocumentsFolder !== null &&
    isWithinFolder(uri, state.appDocumentsFolder.uri)
  );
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

function pruneUriBranch<T>(
  record: Record<string, T>,
  removedUri: string,
): Record<string, T> {
  let changed = false;
  const next: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) {
    if (isWithinFolder(key, removedUri)) {
      changed = true;
      continue;
    }
    next[key] = value;
  }
  return changed ? next : record;
}

const MAX_DIRECTORY_CONCURRENCY = 4;

function createConcurrencyLimiter(limit: number) {
  let active = 0;
  const waiting: (() => void)[] = [];

  const acquire = async (): Promise<void> => {
    if (active < limit) {
      active += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
    });
  };

  const release = () => {
    const next = waiting.shift();
    if (next) {
      next();
    } else {
      active -= 1;
    }
  };

  return async function run<T>(task: () => Promise<T>): Promise<T> {
    await acquire();
    try {
      return await task();
    } finally {
      release();
    }
  };
}

function buildDocumentChanges(
  uriMap: Record<string, string>,
  sourceUri: string,
  sourceIsDirectory: boolean,
  newName: string,
): DocumentPathChange[] {
  return Object.entries(uriMap).map(([from, to]) => ({
    from,
    to,
    title: from === sourceUri && !sourceIsDirectory ? newName : undefined,
  }));
}

const defaultDependencies: WorkspaceExplorerDependencies = {
  pickFolder: pickWorkspaceFolder,
  listDirectory: listWorkspaceDirectory,
  isFolderAccessible: isWorkspaceFolderAccessible,
  readFolders: () => readWorkspaceFolders(),
  writeFolders: (folders) => writeWorkspaceFolders(folders),
  clearFolders: () => clearWorkspaceFolders(),
  getAppDocumentsFolder,
  pickFiles: pickWorkspaceFiles,
  createFile: createWorkspaceFile,
  createFolder: createWorkspaceDirectory,
  copyEntry: copyWorkspaceEntry,
  moveEntry: moveWorkspaceEntry,
  renameEntry: renameWorkspaceEntry,
  deleteEntry: deleteWorkspaceEntry,
  insertFiles: insertWorkspaceFiles,
  updateDocumentPaths: (changes) => documentStore.getState().updateDocumentPaths(changes),
  detachDocumentsUnder: (uri) => documentStore.getState().detachDocumentsUnder(uri),
};

export function createWorkspaceExplorerStore(
  deps: WorkspaceExplorerDependencies = defaultDependencies,
): StoreApi<WorkspaceExplorerState> {
  /** Incremented when initialization is superseded (for example by closing all folders). */
  let initOperation = 0;
  let initPromise: Promise<void> | null = null;
  /** Incremented when folder picking is superseded (for example by closing all folders). */
  let pickOperation = 0;
  /** Incremented when a refresh is superseded (for example by closing all folders). */
  let refreshOperation = 0;
  let directoryRequest = 0;
  const activeDirectoryRequests = new Map<string, number>();
  let parentIndexSource: Record<string, WorkspaceEntry[]> | null = null;
  let parentIndex = new Map<string, string>();

  const findParentUri = (
    state: Pick<WorkspaceExplorerState, "entriesByDir">,
    entryUri: string,
  ): string | null => {
    if (parentIndexSource !== state.entriesByDir) {
      parentIndex = new Map<string, string>();
      for (const [parentUri, entries] of Object.entries(state.entriesByDir)) {
        for (const entry of entries) {
          parentIndex.set(entry.uri, parentUri);
        }
      }
      parentIndexSource = state.entriesByDir;
    }
    return parentIndex.get(entryUri) ?? null;
  };

  return createStore<WorkspaceExplorerState>((set, get) => {
    const loadDirectory = async (
      uri: string,
      options: { expand: boolean; fallback: string },
    ) => {
      if (!hasAvailableFolder(get(), uri)) return;

      const request = ++directoryRequest;
      activeDirectoryRequests.set(uri, request);
      set((state) => ({
        expandedDirs: options.expand
          ? { ...state.expandedDirs, [uri]: true }
          : state.expandedDirs,
        loadingDirs: { ...state.loadingDirs, [uri]: true },
        errorByDir: omitKey(state.errorByDir, uri),
      }));

      // Let React paint the spinner and loading placeholder before the
      // synchronous directory listing runs on the JS thread.
      await yieldToUi();
      if (activeDirectoryRequests.get(uri) !== request) return;
      if (!hasAvailableFolder(get(), uri)) {
        activeDirectoryRequests.delete(uri);
        return;
      }

      try {
        const entries = await deps.listDirectory(uri);
        if (activeDirectoryRequests.get(uri) !== request) return;
        activeDirectoryRequests.delete(uri);
        if (!hasAvailableFolder(get(), uri)) return;
        set((state) => ({
          entriesByDir: { ...state.entriesByDir, [uri]: entries },
          loadingDirs: omitKey(state.loadingDirs, uri),
          errorByDir: omitKey(state.errorByDir, uri),
        }));
      } catch (error) {
        if (activeDirectoryRequests.get(uri) !== request) return;
        activeDirectoryRequests.delete(uri);
        if (!hasAvailableFolder(get(), uri)) return;
        set((state) => ({
          loadingDirs: omitKey(state.loadingDirs, uri),
          errorByDir: {
            ...state.errorByDir,
            [uri]: getErrorMessage(error, options.fallback),
          },
        }));
      }
    };

    const dropFolderState = (uri: string) => {
      const state = get();
      if (!state.folders.some((folder) => folder.uri === uri)) return;

      const folders = state.folders.filter((folder) => folder.uri !== uri);
      for (const key of Array.from(activeDirectoryRequests.keys())) {
        if (isWithinFolder(key, uri) && !hasFolderForUri(folders, key)) {
          activeDirectoryRequests.delete(key);
        }
      }

      const entriesByDir = pruneFolderEntries(state.entriesByDir, uri, folders);
      const expandedDirs = pruneFolderEntries(state.expandedDirs, uri, folders);
      const loadingDirs = pruneFolderEntries(state.loadingDirs, uri, folders);
      const errorByDir = pruneFolderEntries(state.errorByDir, uri, folders);
      const collapsedRoots = omitKey(state.collapsedRoots, uri);

      if (folders.length === 0) {
        pickOperation += 1;
        initOperation += 1;
        initPromise = null;
        refreshOperation += 1;
        deps.clearFolders();
      } else {
        deps.writeFolders(folders);
      }

      const clipboard =
        state.clipboard &&
        isWithinFolder(state.clipboard.uri, uri) &&
        !hasFolderForUri(folders, state.clipboard.uri)
          ? null
          : state.clipboard;

      set({
        folders,
        entriesByDir,
        expandedDirs,
        collapsedRoots,
        loadingDirs,
        errorByDir,
        clipboard,
      });
    };

    const invalidateClipboardUnder = (uri: string) => {
      const clipboard = get().clipboard;
      if (!clipboard) return;
      if (isWithinFolder(clipboard.uri, uri)) {
        set({ clipboard: null });
      }
    };

    return {
      folders: [],
      appDocumentsFolder: null,
      entriesByDir: {},
      expandedDirs: {},
      collapsedRoots: {},
      loadingDirs: {},
      errorByDir: {},
      clipboard: null,
      initialized: false,
      initializing: false,
      busy: false,
      busyTask: null,
      refreshing: false,
      error: null,
      notice: null,

      initialize: () => {
        if (get().initialized) return Promise.resolve();
        if (initPromise) return initPromise;
        set({ initialized: false, initializing: true, error: null, notice: null });

        const request = ++initOperation;
        const promise = (async () => {
        try {
        let appFolder: WorkspaceFolder | null = null;
        try {
          appFolder = deps.getAppDocumentsFolder();
        } catch {
          appFolder = null;
        }

        const appEntriesByDir: Record<string, WorkspaceEntry[]> = {};
        const appErrorByDir: Record<string, string> = {};
        if (appFolder) {
          try {
            appEntriesByDir[appFolder.uri] = await deps.listDirectory(appFolder.uri);
          } catch (error) {
            appErrorByDir[appFolder.uri] = getErrorMessage(
              error,
              "Could not read App Documents.",
            );
          }
          if (request !== initOperation) return;
          set({ appDocumentsFolder: appFolder });
        }

        const persisted = deps.readFolders();
        if (persisted.length === 0) {
          set({
            entriesByDir: appEntriesByDir,
            errorByDir: appErrorByDir,
            initialized: true,
            initializing: false,
          });
          return;
        }

        set({
          entriesByDir: appEntriesByDir,
          errorByDir: appErrorByDir,
        });

        const accessible = persisted.filter((folder) =>
          deps.isFolderAccessible(folder.uri),
        );
        const inaccessibleCount = persisted.length - accessible.length;
        const listLimited = createConcurrencyLimiter(MAX_DIRECTORY_CONCURRENCY);
        const results = await Promise.all(
          accessible.map((folder) =>
            listLimited(async () => {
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
          ),
        );
        if (request !== initOperation) return;

        const restored: WorkspaceFolder[] = [];
        const entriesByDir: Record<string, WorkspaceEntry[]> = {
          ...appEntriesByDir,
        };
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
            entriesByDir: appEntriesByDir,
            expandedDirs: {},
            collapsedRoots: {},
            loadingDirs: {},
            errorByDir: appErrorByDir,
            initialized: true,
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
          errorByDir: appErrorByDir,
          initialized: true,
          initializing: false,
          notice,
        });
        } catch (error) {
          if (request === initOperation) {
            set({
              initialized: false,
              initializing: false,
              error: getErrorMessage(error, "Could not initialize workspace."),
            });
          }
        }
        })();
        initPromise = promise;
        void promise.then(() => {
          if (initPromise === promise) initPromise = null;
        });
        return promise;
      },

      chooseFolder: async () => {
        if (get().busy || get().initializing || get().refreshing) return;
        const request = ++pickOperation;
        set({
          busy: true,
          busyTask: { kind: "choose-folder", message: "Opening folder…" },
          error: null,
          notice: null,
        });

        try {
          const picked = await deps.pickFolder();
          if (request !== pickOperation) return;
          if (!picked) {
            set({ busy: false, busyTask: null });
            return;
          }

          if (get().folders.some((folder) => folder.uri === picked.uri)) {
            set({
              busy: false,
              busyTask: null,
              notice: "That folder is already open.",
            });
            return;
          }

          const entries = await deps.listDirectory(picked.uri);
          if (request !== pickOperation) return;

          const state = get();
          if (state.folders.some((folder) => folder.uri === picked.uri)) {
            set({
              busy: false,
              busyTask: null,
              notice: "That folder is already open.",
            });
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
            busyTask: null,
            refreshing: false,
            error: null,
            notice: null,
          });
        } catch (error) {
          if (request !== pickOperation) return;
          set({
            busy: false,
            busyTask: null,
            error: getErrorMessage(error, "Could not open the folder."),
          });
        }
      },

      removeFolder: (uri) => {
        const state = get();
        if (state.busy || state.refreshing || state.initializing) return;
        if (!state.folders.some((folder) => folder.uri === uri)) return;
        dropFolderState(uri);
        set({ error: null, notice: null });
      },

      renameFolder: (uri, rawName) => {
        const state = get();
        if (state.busy || state.refreshing || state.initializing) return;
        const folder = state.folders.find((candidate) => candidate.uri === uri);
        if (!folder) return;

        let name: string;
        try {
          name = validateEntryName(rawName);
        } catch (error) {
          set({
            error: getErrorMessage(error, "Could not rename the folder."),
            notice: null,
          });
          return;
        }
        if (name === folder.name) {
          set({ error: null });
          return;
        }

        const folders = state.folders.map((candidate) =>
          candidate.uri === uri ? { ...candidate, name } : candidate,
        );
        deps.writeFolders(folders);
        set({
          folders,
          error: null,
          notice: `Renamed folder to "${name}".`,
        });
      },

      renameEntry: async (entry, rawName) => {
        const state = get();
        if (state.busy || state.refreshing || state.initializing) return;
        if (!hasAvailableFolder(state, entry.uri)) {
          set({ error: "That item is no longer in the workspace.", notice: null });
          return;
        }

        let name: string;
        try {
          name = validateEntryName(rawName);
        } catch (error) {
          set({
            error: getErrorMessage(error, "Could not rename the item."),
            notice: null,
          });
          return;
        }
        if (name === entry.name) {
          set({ error: null });
          return;
        }

        const parentUri = findParentUri(state, entry.uri);
        if (!parentUri) {
          set({
            error: "Could not find the parent folder for this item.",
            notice: null,
          });
          return;
        }

        set({
          busy: true,
          busyTask: { kind: "rename", message: `Renaming "${entry.name}"…` },
          error: null,
          notice: null,
        });
        try {
          await yieldToUi();
          const result = await deps.renameEntry(entry, parentUri, name);
          deps.updateDocumentPaths(
            buildDocumentChanges(
              result.uriMap,
              entry.uri,
              entry.isDirectory,
              result.name,
            ),
          );
          invalidateClipboardUnder(entry.uri);
          set({ busy: false, busyTask: null });
          await get().refresh();
          set({ notice: `Renamed "${entry.name}" to "${result.name}".` });
        } catch (error) {
          set({
            busy: false,
            busyTask: null,
            error: getErrorMessage(error, `Could not rename "${entry.name}".`),
            notice: null,
          });
        }
      },

      deleteEntry: async (entry) => {
        const state = get();
        if (state.busy || state.refreshing || state.initializing) return;
        if (!hasAvailableFolder(state, entry.uri)) {
          set({ error: "That item is no longer in the workspace.", notice: null });
          return;
        }

        set({
          busy: true,
          busyTask: { kind: "delete", message: `Deleting "${entry.name}"…` },
          error: null,
          notice: null,
        });
        try {
          await yieldToUi();
          await deps.deleteEntry(
            entry.uri,
            entry.isDirectory,
            entry.isDirectory ? "folder" : "file",
          );
          deps.detachDocumentsUnder(entry.uri);
          invalidateClipboardUnder(entry.uri);
          set((current) => ({
            entriesByDir: pruneUriBranch(current.entriesByDir, entry.uri),
            expandedDirs: pruneUriBranch(current.expandedDirs, entry.uri),
            loadingDirs: pruneUriBranch(current.loadingDirs, entry.uri),
            errorByDir: pruneUriBranch(current.errorByDir, entry.uri),
            busy: false,
            busyTask: null,
          }));
          await get().refresh();
          set({ notice: `Deleted "${entry.name}".` });
        } catch (error) {
          set({
            busy: false,
            busyTask: null,
            error: getErrorMessage(error, `Could not delete "${entry.name}".`),
            notice: null,
          });
        }
      },

      createFile: async (directoryUri, rawName) => {
        const state = get();
        if (state.busy || state.refreshing || state.initializing) return;
        if (!hasAvailableFolder(state, directoryUri)) {
          set({ error: "That folder is no longer available.", notice: null });
          return;
        }
        let name: string;
        try {
          name = validateEntryName(rawName);
        } catch (error) {
          set({
            error: getErrorMessage(error, "Could not create the file."),
            notice: null,
          });
          return;
        }

        set({
          busy: true,
          busyTask: { kind: "create", message: `Creating "${name}"…` },
          error: null,
          notice: null,
        });
        try {
          await yieldToUi();
          const result = await deps.createFile(directoryUri, name);
          set({ busy: false, busyTask: null });
          await get().refresh();
          set({ notice: `Created "${result.name}".` });
        } catch (error) {
          set({
            busy: false,
            busyTask: null,
            error: getErrorMessage(error, `Could not create "${name}".`),
            notice: null,
          });
        }
      },

      createFolder: async (directoryUri, rawName) => {
        const state = get();
        if (state.busy || state.refreshing || state.initializing) return;
        if (!hasAvailableFolder(state, directoryUri)) {
          set({ error: "That folder is no longer available.", notice: null });
          return;
        }
        let name: string;
        try {
          name = validateEntryName(rawName);
        } catch (error) {
          set({
            error: getErrorMessage(error, "Could not create the folder."),
            notice: null,
          });
          return;
        }

        set({
          busy: true,
          busyTask: { kind: "create", message: `Creating "${name}"…` },
          error: null,
          notice: null,
        });
        try {
          await yieldToUi();
          const result = await deps.createFolder(directoryUri, name);
          set({ busy: false, busyTask: null });
          await get().refresh();
          set({ notice: `Created folder "${result.name}".` });
        } catch (error) {
          set({
            busy: false,
            busyTask: null,
            error: getErrorMessage(error, `Could not create folder "${name}".`),
            notice: null,
          });
        }
      },

      insertFiles: async (directoryUri) => {
        const state = get();
        if (state.busy || state.refreshing || state.initializing) return;
        if (!hasAvailableFolder(state, directoryUri)) {
          set({ error: "That folder is no longer available.", notice: null });
          return;
        }

        set({
          busy: true,
          busyTask: { kind: "insert", message: "Choosing files…" },
          error: null,
          notice: null,
        });
        try {
          const files = await deps.pickFiles();
          if (files.length === 0) {
            set({ busy: false, busyTask: null });
            return;
          }
          if (!hasAvailableFolder(get(), directoryUri)) {
            set({
              busy: false,
              busyTask: null,
              notice: "That folder is no longer available.",
            });
            return;
          }
          set({
            busyTask: {
              kind: "insert",
              message:
                files.length === 1
                  ? `Inserting "${files[0].name}"…`
                  : `Inserting ${files.length} files…`,
            },
          });
          await yieldToUi();
          const inserted = await deps.insertFiles(directoryUri, files);
          set({ busy: false, busyTask: null });
          await get().refresh();
          const count = inserted.length;
          set({
            notice:
              count === 1 ? "Inserted 1 file." : `Inserted ${count} files.`,
          });
        } catch (error) {
          set({
            busy: false,
            busyTask: null,
            error: getErrorMessage(error, "Could not insert files."),
            notice: null,
          });
        }
      },

      copyEntry: (entry) => {
        set({
          clipboard: {
            mode: "copy",
            uri: entry.uri,
            name: entry.name,
            isDirectory: entry.isDirectory,
          },
          error: null,
          notice: `Copied "${entry.name}".`,
        });
      },

      cutEntry: (entry) => {
        set({
          clipboard: {
            mode: "cut",
            uri: entry.uri,
            name: entry.name,
            isDirectory: entry.isDirectory,
          },
          error: null,
          notice: `Cut "${entry.name}".`,
        });
      },

      copyFolder: (folder) => {
        set({
          clipboard: {
            mode: "copy",
            uri: folder.uri,
            name: folder.name,
            isDirectory: true,
            rootFolderUri: folder.uri,
          },
          error: null,
          notice: `Copied "${folder.name}".`,
        });
      },

      cutFolder: (folder) => {
        set({
          clipboard: {
            mode: "cut",
            uri: folder.uri,
            name: folder.name,
            isDirectory: true,
            rootFolderUri: folder.uri,
          },
          error: null,
          notice: `Cut "${folder.name}".`,
        });
      },

      pasteEntry: async (directoryUri) => {
        const state = get();
        if (state.busy || state.refreshing || state.initializing) return;
        const clipboard = state.clipboard;
        if (!clipboard) return;
        if (!hasAvailableFolder(state, directoryUri)) {
          set({ error: "That folder is no longer available.", notice: null });
          return;
        }
        if (clipboard.isDirectory && isWithinFolder(directoryUri, clipboard.uri)) {
          set({
            error: `Cannot ${clipboard.mode === "cut" ? "move" : "copy"} "${
              clipboard.name
            }" into itself.`,
            notice: null,
          });
          return;
        }

        const parentUri = findParentUri(state, clipboard.uri);
        if (clipboard.mode === "cut" && !clipboard.rootFolderUri && parentUri === directoryUri) {
          set({
            error: null,
            notice: `"${clipboard.name}" is already in this folder.`,
          });
          return;
        }

        const actionVerb = clipboard.mode === "cut" ? "Moving" : "Copying";
        const itemKind = clipboard.isDirectory ? "folder" : "file";
        set({
          busy: true,
          busyTask: {
            kind: "paste",
            message: `${actionVerb} ${itemKind} "${clipboard.name}"…`,
          },
          error: null,
          notice: null,
        });
        try {
          await yieldToUi();
          const existing = await deps.listDirectory(directoryUri);
          if (
            clipboard.mode === "cut" &&
            !clipboard.rootFolderUri &&
            existing.some((entry) => entry.uri === clipboard.uri)
          ) {
            set({
              busy: false,
              busyTask: null,
              error: null,
              notice: `"${clipboard.name}" is already in this folder.`,
            });
            return;
          }
          const destinationName = uniqueWorkspaceEntryName(
            existing.map((entry) => entry.name),
            clipboard.name,
            clipboard.isDirectory,
          );
          const source: WorkspaceEntry = {
            uri: clipboard.uri,
            name: clipboard.name,
            isDirectory: clipboard.isDirectory,
          };
          const result =
            clipboard.mode === "cut"
              ? await deps.moveEntry(source, directoryUri, destinationName)
              : await deps.copyEntry(source, directoryUri, destinationName);

          if (clipboard.mode === "cut") {
            deps.updateDocumentPaths(
              buildDocumentChanges(
                result.uriMap,
                clipboard.uri,
                clipboard.isDirectory,
                result.name,
              ),
            );
            if (clipboard.rootFolderUri) {
              dropFolderState(clipboard.rootFolderUri);
            }
            set({ clipboard: null });
          }

          set({ busy: false, busyTask: null });
          await get().refresh();
          const renamedSuffix =
            result.name !== clipboard.name ? ` as "${result.name}"` : "";
          set({
            notice:
              clipboard.mode === "cut"
                ? `Moved "${clipboard.name}"${renamedSuffix}.`
                : `Copied "${clipboard.name}"${renamedSuffix}.`,
          });
        } catch (error) {
          set({
            busy: false,
            busyTask: null,
            error: getErrorMessage(
              error,
              clipboard.mode === "cut"
                ? `Could not move "${clipboard.name}".`
                : `Could not copy "${clipboard.name}".`,
            ),
            notice: null,
          });
        }
      },

      clearClipboard: () => set({ clipboard: null }),

      toggleRoot: (uri) => {
        const state = get();
        if (
          !state.folders.some((folder) => folder.uri === uri) &&
          state.appDocumentsFolder?.uri !== uri
        ) {
          return;
        }
        if (state.collapsedRoots[uri]) {
          set({ collapsedRoots: omitKey(state.collapsedRoots, uri) });
          return;
        }
        set({ collapsedRoots: { ...state.collapsedRoots, [uri]: true } });
      },

      toggleDirectory: async (uri) => {
        const state = get();
        if (state.loadingDirs[uri]) return;
        if (!hasAvailableFolder(state, uri)) return;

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
        if (state.loadingDirs[uri]) return;
        if (!hasAvailableFolder(state, uri)) return;
        await loadDirectory(uri, {
          expand: true,
          fallback: "Could not read folder.",
        });
      },

      refresh: async () => {
        const state = get();
        const appFolder = state.appDocumentsFolder;
        const roots = appFolder
          ? [appFolder, ...state.folders.filter((folder) => folder.uri !== appFolder.uri)]
          : state.folders;
        if (
          roots.length === 0 ||
          state.refreshing ||
          state.busy ||
          state.initializing
        ) {
          return;
        }

        const request = ++refreshOperation;
        const previouslyExpanded = state.expandedDirs;
        const listLimited = createConcurrencyLimiter(MAX_DIRECTORY_CONCURRENCY);
        set({ refreshing: true, error: null });

        try {
          const rootListings = await Promise.all(
            roots.map((folder) =>
              listLimited(async () => {
                const entries = await deps.listDirectory(folder.uri);
                return { folder, entries };
              }),
            ),
          );
          if (request !== refreshOperation) return;

          const rootUris = new Set(roots.map((folder) => folder.uri));
          // Keep previously loaded collapsed caches. Reachability pruning below
          // removes entries that no longer exist under their refreshed parent.
          const entriesByDir: Record<string, WorkspaceEntry[]> = {};
          for (const [uri, entries] of Object.entries(state.entriesByDir)) {
            if (!rootUris.has(uri)) entriesByDir[uri] = entries;
          }
          const expandedDirs: Record<string, boolean> = {};
          const errorByDir: Record<string, string> = {};
          for (const { folder, entries } of rootListings) {
            entriesByDir[folder.uri] = entries;
          }

          const requestedDirs = new Set<string>();
          const loadExpanded = async (entries: WorkspaceEntry[]): Promise<void> => {
            const directories = entries.filter(
              (entry) =>
                entry.isDirectory &&
                previouslyExpanded[entry.uri] === true &&
                !requestedDirs.has(entry.uri),
            );
            for (const directory of directories) requestedDirs.add(directory.uri);
            await Promise.all(
              directories.map(async (directory) => {
                let children: WorkspaceEntry[];
                try {
                  children = await listLimited(() =>
                    deps.listDirectory(directory.uri),
                  );
                } catch (error) {
                  if (request !== refreshOperation) return;
                  delete entriesByDir[directory.uri];
                  expandedDirs[directory.uri] = true;
                  errorByDir[directory.uri] = getErrorMessage(
                    error,
                    "Could not read folder.",
                  );
                  return;
                }
                if (request !== refreshOperation) return;
                entriesByDir[directory.uri] = children;
                expandedDirs[directory.uri] = true;
                await loadExpanded(children);
              }),
            );
          };

          await Promise.all(
            rootListings.map(({ entries }) => loadExpanded(entries)),
          );
          if (request !== refreshOperation) return;

          const reachable = new Set<string>();
          const keepReachable = (entries: WorkspaceEntry[]) => {
            for (const entry of entries) {
              if (!entry.isDirectory) continue;
              const children = entriesByDir[entry.uri];
              if (!children) continue;
              reachable.add(entry.uri);
              keepReachable(children);
            }
          };
          for (const { entries } of rootListings) keepReachable(entries);
          for (const uri of Object.keys(entriesByDir)) {
            if (!rootUris.has(uri) && !reachable.has(uri)) {
              delete entriesByDir[uri];
            }
          }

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
        initPromise = null;
        refreshOperation += 1;
        activeDirectoryRequests.clear();
        deps.clearFolders();
        const state = get();
        const appFolder = state.appDocumentsFolder;
        const entriesByDir =
          appFolder && state.entriesByDir[appFolder.uri]
            ? { [appFolder.uri]: state.entriesByDir[appFolder.uri] }
            : {};
        const errorByDir =
          appFolder && state.errorByDir[appFolder.uri]
            ? { [appFolder.uri]: state.errorByDir[appFolder.uri] }
            : {};
        set({
          folders: [],
          entriesByDir,
          expandedDirs: {},
          collapsedRoots: {},
          loadingDirs: {},
          errorByDir,
          clipboard: null,
          initializing: false,
          busy: false,
          busyTask: null,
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

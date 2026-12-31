import { AppState, type AppStateStatus } from "react-native";

import {
  getDocumentUriAccess,
  releaseDocumentUriAccess,
  type DocumentUriAccess,
} from "./documentAccess";
import {
  documentStore,
  type DocumentStore,
  type EditorDocument,
} from "./documentStore";
import { readTextDocumentContent } from "./fileService";
import {
  readRecoveryDraft,
  removeRecoveryDraft,
  writeRecoveryDraft,
} from "./recoveryStorage";
import { SAMPLE_CODE, SAMPLE_DOCUMENT_NAME } from "./sampleDocument";
import {
  clearWorkspaceSession,
  readWorkspaceSession,
  writeWorkspaceSession,
  type PersistedDocumentSession,
  type PersistedWorkspaceSession,
} from "./sessionStorage";

export const WORKSPACE_AUTOSAVE_DELAY_MS = 800;

export interface WorkspaceSessionMetadataStorage {
  read(): PersistedWorkspaceSession | null;
  write(session: PersistedWorkspaceSession): void;
  clear(): void;
}

export interface WorkspaceDraftStorage {
  write(id: string, content: string): void | Promise<void>;
  read(id: string): Promise<string | null>;
  remove(id: string): void;
}

export interface WorkspaceSessionDependencies {
  store: DocumentStore;
  metadata: WorkspaceSessionMetadataStorage;
  drafts: WorkspaceDraftStorage;
  readUriContent: (uri: string, name: string) => Promise<string>;
  getUriAccess?: (uri: string) => DocumentUriAccess | null;
  releaseUriAccess?: (uri: string) => void;
  debounceMs?: number;
}

export interface RestoreWorkspaceResult {
  restoredCount: number;
  recoveredDirtyTitles: string[];
  skippedTitles: string[];
  lostChangesTitles: string[];
}

export interface WorkspaceSession {
  start(): () => void;
  stop(): void;
  restore(): Promise<RestoreWorkspaceResult>;
  flush(): Promise<void>;
  handleAppStateChange(state: AppStateStatus): void;
}

function emptyRestoreResult(): RestoreWorkspaceResult {
  return {
    restoredCount: 0,
    recoveredDirtyTitles: [],
    skippedTitles: [],
    lostChangesTitles: [],
  };
}

function needsDraft(doc: EditorDocument): boolean {
  return doc.uri === null || doc.isDirty || doc.forceDirty;
}

function isContentUri(uri: string | null | undefined): uri is string {
  return typeof uri === "string" && uri.startsWith("content://");
}

/**
 * Earlier versions auto-created an untitled sample `main.ts` on every launch
 * when no files were open. Once sessions persisted, that sample was saved and
 * kept restoring, hiding the welcome screen. Drop it when restoring unmodified.
 */
function isLegacySampleDocument(
  entry: PersistedDocumentSession,
  content: string,
): boolean {
  return (
    entry.uri === null &&
    entry.title === SAMPLE_DOCUMENT_NAME &&
    entry.language === "typescript" &&
    !entry.isDirty &&
    content === SAMPLE_CODE
  );
}

export function createWorkspaceSession(
  deps: WorkspaceSessionDependencies,
): WorkspaceSession {
  const { store, metadata, drafts } = deps;
  const debounceMs = deps.debounceMs ?? WORKSPACE_AUTOSAVE_DELAY_MS;

  let started = false;
  let ready = false;
  let restoring = false;
  let restorePromise: Promise<RestoreWorkspaceResult> | null = null;
  let restoreFailed = false;
  let unsubscribeStore: (() => void) | null = null;
  let appStateSubscription: { remove: () => void } | null = null;
  let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  let metadataTimer: ReturnType<typeof setTimeout> | null = null;
  let metadataDirty = false;
  const pendingDraftIds = new Set<string>();
  const persistedDraftIds = new Set<string>();
  const inFlightDraftIds = new Set<string>();
  const draftGenerations = new Map<string, number>();
  let draftFlushQueue: Promise<void> = Promise.resolve();

  const safeRemoveDraft = (id: string) => {
    try {
      drafts.remove(id);
    } catch (error) {
      console.warn(`Failed to remove recovery draft for "${id}"`, error);
    }
  };

  const bumpDraftGeneration = (id: string) => {
    draftGenerations.set(id, (draftGenerations.get(id) ?? 0) + 1);
  };

  const clearAutosaveTimer = () => {
    if (autosaveTimer !== null) {
      clearTimeout(autosaveTimer);
      autosaveTimer = null;
    }
  };

  const clearMetadataTimer = () => {
    if (metadataTimer !== null) {
      clearTimeout(metadataTimer);
      metadataTimer = null;
    }
  };

  const writeMetadata = (state = store.getState()) => {
    metadataDirty = false;
    clearMetadataTimer();
    try {
      metadata.write({
        version: 1,
        activeId: state.activeId,
        untitledCounter: state.untitledCounter,
        documents: state.documents.map((doc) => ({
          id: doc.id,
          title: doc.title,
          uri: doc.uri,
          language: doc.language,
          isDirty: doc.isDirty,
          canWrite: doc.canWrite,
          hasDraft: persistedDraftIds.has(doc.id),
          cursorLine: doc.stateManager.cursorLine,
          cursorColumn: doc.stateManager.cursorColumn,
          scrollX: doc.stateManager.scrollOffset.x,
          scrollY: doc.stateManager.scrollOffset.y,
        })),
      });
    } catch (error) {
      console.warn("Failed to save workspace session", error);
    }
  };

  const performFlush = async (shouldWriteMetadata: boolean) => {
    const ids = Array.from(pendingDraftIds);
    pendingDraftIds.clear();
    const entries: {
      id: string;
      title: string;
      content: string;
      generation: number;
    }[] = [];

    for (const id of ids) {
      const doc = store.getState().documents.find((candidate) => candidate.id === id);
      if (!doc || !needsDraft(doc)) continue;
      entries.push({
        id,
        title: doc.title,
        content: doc.stateManager.getContent(),
        generation: draftGenerations.get(id) ?? 0,
      });
      inFlightDraftIds.add(id);
    }

    await Promise.all(
      entries.map(async (entry) => {
        try {
          await drafts.write(entry.id, entry.content);
          const currentDoc = store
            .getState()
            .documents.find((candidate) => candidate.id === entry.id);
          const currentGeneration = draftGenerations.get(entry.id) ?? 0;
          if (
            currentGeneration !== entry.generation ||
            !currentDoc ||
            !needsDraft(currentDoc)
          ) {
            persistedDraftIds.delete(entry.id);
            safeRemoveDraft(entry.id);
          } else {
            persistedDraftIds.add(entry.id);
          }
        } catch (error) {
          console.warn(`Failed to autosave recovery draft for "${entry.title}"`, error);
        } finally {
          inFlightDraftIds.delete(entry.id);
        }
      }),
    );

    if (shouldWriteMetadata) {
      writeMetadata();
    }
  };

  const flush = (): Promise<void> => {
    clearAutosaveTimer();
    const shouldWriteMetadata = ready && !restoring;
    const task = draftFlushQueue.then(() => performFlush(shouldWriteMetadata));
    draftFlushQueue = task.catch(() => {});
    return task;
  };

  const armAutosave = () => {
    clearAutosaveTimer();
    clearMetadataTimer();
    metadataDirty = true;
    autosaveTimer = setTimeout(() => {
      autosaveTimer = null;
      flush();
    }, debounceMs);
  };

  const ensureAutosave = () => {
    if (autosaveTimer === null && pendingDraftIds.size > 0) {
      armAutosave();
    }
  };

  /**
   * Coalesce metadata writes so rapid store updates (tabs, save state, cursor
   * and scroll snapshots) do not synchronously serialize to MMKV each time.
   * When a draft autosave is already pending, its flush persists both together.
   */
  const scheduleMetadataWrite = () => {
    metadataDirty = true;
    if (autosaveTimer !== null) {
      clearMetadataTimer();
      return;
    }
    if (metadataTimer !== null) return;
    metadataTimer = setTimeout(() => {
      metadataTimer = null;
      if (!metadataDirty || !ready || restoring) return;
      writeMetadata();
    }, debounceMs);
  };

  const handleContentChange = (id: string) => {
    if (!ready || restoring) return;
    const doc = store.getState().documents.find((candidate) => candidate.id === id);
    if (!doc || !(needsDraft(doc) || doc.stateManager.isModified())) return;
    pendingDraftIds.add(id);
    armAutosave();
  };

  const handleViewStateChange = (id: string) => {
    if (!ready || restoring) return;
    if (!store.getState().documents.some((candidate) => candidate.id === id)) return;
    scheduleMetadataWrite();
  };

  const handleStoreChange = (
    state: ReturnType<DocumentStore["getState"]>,
    previousState: ReturnType<DocumentStore["getState"]>,
  ) => {
    if (!ready || restoring) return;

    const nextUris = new Set(
      state.documents
        .map((doc) => doc.uri)
        .filter((uri): uri is string => uri !== null),
    );

    for (const previous of previousState.documents) {
      const current = state.documents.find((doc) => doc.id === previous.id);
      if (!current || !needsDraft(current)) {
        const hadPersistedDraft = persistedDraftIds.delete(previous.id);
        pendingDraftIds.delete(previous.id);
        if (hadPersistedDraft || !current || inFlightDraftIds.has(previous.id)) {
          bumpDraftGeneration(previous.id);
          safeRemoveDraft(previous.id);
        }
      }
      if (isContentUri(previous.uri) && !nextUris.has(previous.uri)) {
        deps.releaseUriAccess?.(previous.uri);
      }
    }

    for (const doc of state.documents) {
      if (!needsDraft(doc)) {
        pendingDraftIds.delete(doc.id);
        continue;
      }
      if (!persistedDraftIds.has(doc.id) && !pendingDraftIds.has(doc.id)) {
        pendingDraftIds.add(doc.id);
      }
    }

    ensureAutosave();
    scheduleMetadataWrite();
  };

  const handleAppStateChange = (state: AppStateStatus) => {
    if (!ready || restoring) return;
    if (state === "background" || state === "inactive") {
      void flush();
    }
  };

  const performRestore = async (): Promise<RestoreWorkspaceResult> => {
    const result = emptyRestoreResult();
    ensureStarted();
    restoreFailed = false;

    if (store.getState().documents.length > 0) {
      ready = true;
      writeMetadata();
      return result;
    }

    restoring = true;
    const createdDocumentIds: string[] = [];
    const draftsToRemove = new Set<string>();
    const previousState = store.getState();
    const previousActiveId = previousState.activeId;
    const previousUntitledCounter = previousState.untitledCounter;
    let session: PersistedWorkspaceSession | null = null;
    try {
      session = metadata.read();
      if (!session || session.documents.length === 0) {
        if (session) {
          try {
            metadata.clear();
          } catch (error) {
            console.warn("Failed to clear empty workspace session", error);
          }
        }
        return result;
      }

      const restoredIds = new Set<string>();
      let skippedLegacySamples = 0;
      for (const entry of session.documents) {
        let content: string | null = null;
        let usedDraft = false;

        if (entry.hasDraft) {
          try {
            content = await drafts.read(entry.id);
            if (content !== null) usedDraft = true;
          } catch (error) {
            console.warn(`Failed to read recovery draft for "${entry.title}"`, error);
          }
        }

        if (content === null) {
          if (entry.uri) {
            try {
              content = await deps.readUriContent(entry.uri, entry.title);
            } catch (error) {
              console.warn(`Could not restore "${entry.title}"`, error);
              result.skippedTitles.push(entry.title);
              if (isContentUri(entry.uri)) deps.releaseUriAccess?.(entry.uri);
              continue;
            }
          } else {
            content = "";
          }
        }

        if (isLegacySampleDocument(entry, content)) {
          draftsToRemove.add(entry.id);
          skippedLegacySamples += 1;
          continue;
        }

        if (entry.isDirty && !usedDraft) {
          result.lostChangesTitles.push(entry.title);
        }

        const forceDirty = entry.isDirty && usedDraft;
        let canWrite = entry.canWrite;
        if (isContentUri(entry.uri)) {
          const access = deps.getUriAccess ? deps.getUriAccess(entry.uri) : null;
          // Unknown/revoked access for a content URI must never become writable
          // just because the persisted session previously recorded it as such.
          canWrite = access?.canWrite === true;
        }

        const id = store.getState().createDocument({
          id: entry.id,
          title: entry.title,
          uri: entry.uri,
          content,
          language: entry.language,
          saved: true,
          forceDirty,
          canWrite,
          activate: false,
        });
        createdDocumentIds.push(id);

        const doc = store.getState().documents.find((candidate) => candidate.id === id);
        if (doc) {
          if (entry.cursorLine !== undefined && entry.cursorColumn !== undefined) {
            doc.stateManager.setCursor(entry.cursorLine, entry.cursorColumn);
          }
          if (entry.scrollX !== undefined && entry.scrollY !== undefined) {
            doc.stateManager.scrollOffset = { x: entry.scrollX, y: entry.scrollY };
          }
        }

        if (usedDraft) {
          persistedDraftIds.add(entry.id);
        } else {
          draftsToRemove.add(entry.id);
        }
        if (forceDirty) {
          result.recoveredDirtyTitles.push(entry.title);
        }
        restoredIds.add(entry.id);
        result.restoredCount += 1;
      }

      for (const entry of session.documents) {
        if (!restoredIds.has(entry.id)) {
          draftsToRemove.add(entry.id);
        }
      }

      if (
        restoredIds.size === 0 &&
        skippedLegacySamples === session.documents.length
      ) {
        try {
          metadata.clear();
        } catch (error) {
          console.warn("Failed to clear legacy sample session", error);
        }
        for (const id of draftsToRemove) {
          safeRemoveDraft(id);
        }
        return result;
      }

      const restoredState = store.getState();
      const firstRestoredId = restoredState.documents[0]?.id ?? null;
      const activeId =
        session.activeId && restoredIds.has(session.activeId)
          ? session.activeId
          : firstRestoredId;
      store.setState({
        activeId,
        untitledCounter: session.untitledCounter,
      });

      for (const doc of store.getState().documents) {
        if (needsDraft(doc) && !persistedDraftIds.has(doc.id)) {
          pendingDraftIds.add(doc.id);
        }
      }

      for (const id of draftsToRemove) {
        safeRemoveDraft(id);
      }
      return result;
    } catch (error) {
      restoreFailed = true;
      console.warn("Failed to restore workspace session", error);
      for (const id of [...createdDocumentIds].reverse()) {
        persistedDraftIds.delete(id);
        pendingDraftIds.delete(id);
        store.getState().closeDocument(id);
      }
      store.setState({
        activeId: previousActiveId,
        untitledCounter: previousUntitledCounter,
      });
      return emptyRestoreResult();
    } finally {
      restoring = false;
      ready = !restoreFailed;
      if (!restoreFailed) {
        ensureAutosave();
        if (store.getState().documents.length > 0) {
          writeMetadata();
        } else {
          metadataDirty = false;
          clearMetadataTimer();
        }
      }
    }
  };

  function ensureStarted() {
    if (started) return;
    started = true;
    store.setContentChangeHandler(handleContentChange);
    store.setViewStateChangeHandler(handleViewStateChange);
    unsubscribeStore = store.subscribe((state, previousState) => {
      handleStoreChange(state, previousState);
    });
    appStateSubscription = AppState.addEventListener("change", handleAppStateChange);
  }

  const stop = () => {
    if (!started) return;
    if (ready && !restoring) {
      void flush();
    } else {
      clearAutosaveTimer();
      clearMetadataTimer();
    }
    store.setContentChangeHandler(null);
    store.setViewStateChangeHandler(null);
    unsubscribeStore?.();
    unsubscribeStore = null;
    appStateSubscription?.remove();
    appStateSubscription = null;
    started = false;
    ready = false;
    restorePromise = null;
  };

  return {
    start() {
      ensureStarted();
      return stop;
    },
    stop,
    restore() {
      if (restorePromise) return restorePromise;
      ensureStarted();
      const request = performRestore();
      restorePromise = request;
      void request.then(
        () => {
          if (restoreFailed && restorePromise === request) {
            restorePromise = null;
          }
        },
        () => {
          if (restorePromise === request) {
            restorePromise = null;
          }
        },
      );
      return request;
    },
    flush,
    handleAppStateChange,
  };
}

export const workspaceSession = createWorkspaceSession({
  store: documentStore,
  metadata: {
    read: readWorkspaceSession,
    write: writeWorkspaceSession,
    clear: clearWorkspaceSession,
  },
  drafts: {
    write: writeRecoveryDraft,
    read: readRecoveryDraft,
    remove: removeRecoveryDraft,
  },
  readUriContent: async (uri, name) =>
    (await readTextDocumentContent(uri, name)).content,
  getUriAccess: getDocumentUriAccess,
  releaseUriAccess: releaseDocumentUriAccess,
});

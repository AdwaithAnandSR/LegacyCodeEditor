import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { LineEnding, SyntaxLanguage } from "editor-engine";

import { EditorStateManager } from "../editor/EditorStateManager";
import { useEditorPreferences } from "../store/useEditorPreferences";
import {
  defaultExtensionForLanguage,
  detectLanguageFromFilename,
  sanitizeFileName,
} from "./languages";

export interface EditorDocument {
  id: string;
  /** Display name, e.g. `main.ts` or `untitled.js`. */
  title: string;
  /** Save target for direct saves; null for unsaved/new documents. */
  uri: string | null;
  language: SyntaxLanguage;
  isDirty: boolean;
  /**
   * Keeps a recovered dirty draft marked dirty even though the restored manager
   * starts from a clean baseline. Cleared when the document is saved.
   */
  forceDirty: boolean;
  /** False when the backing provider only grants read access to an external URI. */
  canWrite: boolean;
  stateManager: EditorStateManager;
}

export interface CreateDocumentOptions {
  /** Preserve an existing document id (used when restoring a session). */
  id?: string;
  title?: string;
  content?: string;
  uri?: string | null;
  language?: SyntaxLanguage;
  /** Whether the content should start in a clean, already-saved state. */
  saved?: boolean;
  /** Mark a restored draft as dirty until it is explicitly saved. */
  forceDirty?: boolean;
  /** When false, create the document in the background without activating it. */
  activate?: boolean;
  /** Whether direct saves to the document URI are allowed. Defaults to true. */
  canWrite?: boolean;
}

export interface OpenDocumentInput {
  name: string;
  uri: string;
  content: string;
  language?: SyntaxLanguage;
  canWrite?: boolean;
}

export interface DocumentMetadataUpdate {
  title?: string;
  uri?: string | null;
  language?: SyntaxLanguage;
  canWrite?: boolean;
}

export interface DocumentPathChange {
  from: string;
  to: string;
  title?: string;
}

export interface DocumentEnginePreferences {
  insertSpaces?: boolean;
  lineEnding?: LineEnding;
}

export interface DocumentStoreDependencies {
  createManager: () => EditorStateManager;
  createId?: () => string;
}

export interface DocumentStoreState {
  documents: EditorDocument[];
  activeId: string | null;
  untitledCounter: number;

  createDocument: (options?: CreateDocumentOptions) => string;
  openDocument: (input: OpenDocumentInput) => string;
  setActiveDocument: (id: string) => void;
  closeDocument: (id: string) => boolean;
  markDocumentSaved: (id: string, updates?: DocumentMetadataUpdate) => void;
  updateDocumentPaths: (changes: DocumentPathChange[]) => void;
  detachDocumentsUnder: (uri: string) => void;
  setDocumentLanguage: (id: string, language: SyntaxLanguage) => void;
  applyPreferences: (preferences: DocumentEnginePreferences) => void;
  disposeAll: () => void;
}

function defaultCanWriteForUri(uri: string | null | undefined): boolean {
  return !(typeof uri === "string" && uri.startsWith("content://"));
}

function isDocumentUriWithin(uri: string, parent: string): boolean {
  if (uri === parent) return true;
  const base = parent.replace(/\/+$/, "");
  return (
    uri.startsWith(`${base}/`) ||
    uri.startsWith(`${base}%2F`) ||
    uri.startsWith(`${base}%2f`)
  );
}

export interface DocumentStore extends StoreApi<DocumentStoreState> {
  setContentChangeHandler: (handler: ((id: string) => void) | null) => void;
  setViewStateChangeHandler: (handler: ((id: string) => void) | null) => void;
}

export function untitledTitle(language: SyntaxLanguage, sequence: number): string {
  const extension = defaultExtensionForLanguage(language);
  return sequence === 1 ? `untitled${extension}` : `untitled-${sequence}${extension}`;
}

const defaultDependencies: DocumentStoreDependencies = {
  createManager: () => new EditorStateManager(),
};

export function createDocumentStore(deps: DocumentStoreDependencies = defaultDependencies): DocumentStore {
  let idCounter = 0;
  const createId = deps.createId ?? (() => `doc-${++idCounter}`);
  let contentChangeHandler: ((id: string) => void) | null = null;
  let viewStateChangeHandler: ((id: string) => void) | null = null;

  const store = createStore<DocumentStoreState>((set, get) => {
    const nextUniqueId = () => {
      let id = createId();
      while (get().documents.some((candidate) => candidate.id === id)) {
        id = createId();
      }
      return id;
    };

    const syncDirty = (id: string) => {
      const doc = get().documents.find((candidate) => candidate.id === id);
      if (!doc) return;
      const isDirty = doc.forceDirty || doc.stateManager.isModified();
      if (doc.isDirty === isDirty) return;
      set((state) => ({
        documents: state.documents.map((candidate) =>
          candidate.id === id ? { ...candidate, isDirty } : candidate,
        ),
      }));
    };

    return {
      documents: [],
      activeId: null,
      untitledCounter: 0,

      createDocument: (options = {}) => {
        const preferences = useEditorPreferences.getState();
        const rawTitle = options.title?.trim();
        const providedTitle = rawTitle ? sanitizeFileName(rawTitle, "") : "";
        const language =
          options.language ??
          (providedTitle
            ? detectLanguageFromFilename(providedTitle)
            : preferences.defaultLanguage);

        let title = providedTitle;
        let untitledCounter = get().untitledCounter;
        if (!title) {
          untitledCounter += 1;
          title = untitledTitle(language, untitledCounter);
        }

        const manager = deps.createManager();
        manager.loadContent(options.content ?? "");
        manager.setLanguage(language);
        manager.applyPreferences({
          insertSpaces: preferences.insertSpaces,
          lineEnding: preferences.lineEnding,
        });
        if (options.saved) manager.markSaved();

        const id =
          options.id && !get().documents.some((candidate) => candidate.id === options.id)
            ? options.id
            : nextUniqueId();
        const forceDirty = options.forceDirty === true;
        const document: EditorDocument = {
          id,
          title,
          uri: options.uri ?? null,
          language,
          isDirty: forceDirty || manager.isModified(),
          forceDirty,
          canWrite: options.canWrite ?? defaultCanWriteForUri(options.uri),
          stateManager: manager,
        };

        set((state) => ({
          documents: [...state.documents, document],
          activeId: options.activate === false ? state.activeId : id,
          untitledCounter,
        }));

        manager.setOnDocumentChange(() => syncDirty(id));
        manager.setOnContentChange(() => contentChangeHandler?.(id));
        manager.setOnViewStateChange(() => viewStateChangeHandler?.(id));
        return id;
      },

      openDocument: (input) => {
        if (input.uri) {
          const existing = get().documents.find((doc) => doc.uri === input.uri);
          if (existing) {
            set({ activeId: existing.id });
            return existing.id;
          }
        }
        return get().createDocument({
          title: input.name,
          content: input.content,
          uri: input.uri,
          language: input.language ?? detectLanguageFromFilename(input.name),
          saved: true,
          canWrite: input.canWrite ?? defaultCanWriteForUri(input.uri),
        });
      },

      setActiveDocument: (id) => {
        if (!get().documents.some((doc) => doc.id === id)) return;
        if (get().activeId === id) return;
        set({ activeId: id });
      },

      closeDocument: (id) => {
        const state = get();
        const index = state.documents.findIndex((doc) => doc.id === id);
        if (index < 0) return false;

        const closing = state.documents[index];
        closing.stateManager.setOnDocumentChange(null);
        closing.stateManager.setOnContentChange(null);
        closing.stateManager.setOnViewStateChange(null);

        const documents = state.documents.filter((doc) => doc.id !== id);
        let activeId = state.activeId;
        if (activeId === id) {
          const next = documents[Math.min(index, documents.length - 1)];
          activeId = next?.id ?? null;
        }
        set({ documents, activeId });
        // Dispose only after React has committed the document removal and the
        // mounted editor's cleanup has detached its callbacks.
        closing.stateManager.requestDispose();
        return true;
      },

      markDocumentSaved: (id, updates = {}) => {
        const doc = get().documents.find((candidate) => candidate.id === id);
        if (!doc) return;

        const nextLanguage = updates.language ?? doc.language;
        if (nextLanguage !== doc.language) {
          doc.stateManager.setLanguage(nextLanguage);
        }
        doc.stateManager.markSaved();

        const hasUriUpdate = Object.prototype.hasOwnProperty.call(updates, "uri");
        set((state) => ({
          documents: state.documents.map((candidate) =>
            candidate.id === id
              ? {
                  ...candidate,
                  title: updates.title ?? candidate.title,
                  uri: hasUriUpdate ? updates.uri ?? null : candidate.uri,
                  language: nextLanguage,
                  canWrite: updates.canWrite ?? candidate.canWrite,
                  forceDirty: false,
                  isDirty: false,
                }
              : candidate,
          ),
        }));
      },

      updateDocumentPaths: (changes) => {
        if (changes.length === 0) return;
        const byFrom = new Map<string, DocumentPathChange>();
        for (const change of changes) {
          byFrom.set(change.from, change);
        }

        let changed = false;
        const documents = get().documents.map((doc) => {
          if (!doc.uri) return doc;
          const change = byFrom.get(doc.uri);
          if (!change) return doc;
          changed = true;
          const nextTitle = change.title ?? doc.title;
          const nextLanguage =
            change.title !== undefined
              ? detectLanguageFromFilename(change.title)
              : doc.language;
          if (nextLanguage !== doc.language) {
            doc.stateManager.setLanguage(nextLanguage);
          }
          return {
            ...doc,
            title: nextTitle,
            uri: change.to,
            language: nextLanguage,
          };
        });
        if (changed) set({ documents });
      },

      detachDocumentsUnder: (uri) => {
        let changed = false;
        const documents = get().documents.map((doc) => {
          if (!doc.uri || !isDocumentUriWithin(doc.uri, uri)) return doc;
          changed = true;
          return {
            ...doc,
            uri: null,
            canWrite: true,
            isDirty: true,
            forceDirty: true,
          };
        });
        if (changed) set({ documents });
      },

      setDocumentLanguage: (id, language) => {
        const doc = get().documents.find((candidate) => candidate.id === id);
        if (!doc || doc.language === language) return;
        doc.stateManager.setLanguage(language);
        set((state) => ({
          documents: state.documents.map((candidate) =>
            candidate.id === id ? { ...candidate, language } : candidate,
          ),
        }));
      },

      applyPreferences: (preferences) => {
        for (const doc of get().documents) {
          doc.stateManager.applyPreferences(preferences);
        }
      },

      disposeAll: () => {
        const documents = get().documents;
        set({ documents: [], activeId: null, untitledCounter: 0 });
        for (const doc of documents) {
          doc.stateManager.setOnDocumentChange(null);
          doc.stateManager.setOnContentChange(null);
          doc.stateManager.setOnViewStateChange(null);
          doc.stateManager.requestDispose();
        }
      },
    };
  });

  return Object.assign(store, {
    setContentChangeHandler(handler: ((id: string) => void) | null) {
      contentChangeHandler = handler;
    },
    setViewStateChangeHandler(handler: ((id: string) => void) | null) {
      viewStateChangeHandler = handler;
    },
  });
}

export const documentStore = createDocumentStore(defaultDependencies);

export function useDocumentStore<T>(selector: (state: DocumentStoreState) => T): T {
  return useStore(documentStore, selector);
}

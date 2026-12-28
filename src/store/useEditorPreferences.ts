import { create } from "zustand";
import type { LineEnding, SyntaxLanguage } from "editor-engine";

import {
  DEFAULT_EDITOR_PREFERENCES,
  clearEditorPreferences,
  defaultPreferenceStorage,
  readEditorPreferences,
  saveEditorPreference,
  type EditorPreferenceValues,
  type PreferenceStorage,
} from "./preferencesStorage";

export { DEFAULT_EDITOR_PREFERENCES };
export type { EditorPreferenceValues };

export interface EditorPreferencesState extends EditorPreferenceValues {
  setDirectionalLockEnabled: (enabled: boolean) => void;
  setInsertSpaces: (enabled: boolean) => void;
  setLineEnding: (lineEnding: LineEnding) => void;
  setDefaultLanguage: (language: SyntaxLanguage) => void;
  resetPreferences: () => void;
}

export function createEditorPreferencesStore(
  storage: PreferenceStorage = defaultPreferenceStorage,
) {
  return create<EditorPreferencesState>((set) => ({
    ...readEditorPreferences(storage),
    setDirectionalLockEnabled: (enabled: boolean) => {
      saveEditorPreference(storage, "directionalLockEnabled", enabled);
      set({ directionalLockEnabled: enabled });
    },
    setInsertSpaces: (enabled: boolean) => {
      saveEditorPreference(storage, "insertSpaces", enabled);
      set({ insertSpaces: enabled });
    },
    setLineEnding: (lineEnding: LineEnding) => {
      saveEditorPreference(storage, "lineEnding", lineEnding);
      set({ lineEnding });
    },
    setDefaultLanguage: (language: SyntaxLanguage) => {
      saveEditorPreference(storage, "defaultLanguage", language);
      set({ defaultLanguage: language });
    },
    resetPreferences: () => {
      clearEditorPreferences(storage);
      set({ ...DEFAULT_EDITOR_PREFERENCES });
    },
  }));
}

export const useEditorPreferences = createEditorPreferencesStore();

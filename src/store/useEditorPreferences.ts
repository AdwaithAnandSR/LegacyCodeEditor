import { create } from "zustand";
import type { LineEnding, SyntaxLanguage } from "editor-engine";

export const DEFAULT_EDITOR_PREFERENCES = {
  directionalLockEnabled: true,
  insertSpaces: true,
  lineEnding: "lf" as LineEnding,
  defaultLanguage: "javascript" as SyntaxLanguage,
} as const;

export interface EditorPreferencesState {
  directionalLockEnabled: boolean;
  insertSpaces: boolean;
  lineEnding: LineEnding;
  defaultLanguage: SyntaxLanguage;
  setDirectionalLockEnabled: (enabled: boolean) => void;
  setInsertSpaces: (enabled: boolean) => void;
  setLineEnding: (lineEnding: LineEnding) => void;
  setDefaultLanguage: (language: SyntaxLanguage) => void;
  resetPreferences: () => void;
}

export const useEditorPreferences = create<EditorPreferencesState>((set) => ({
  ...DEFAULT_EDITOR_PREFERENCES,
  setDirectionalLockEnabled: (enabled: boolean) =>
    set({ directionalLockEnabled: enabled }),
  setInsertSpaces: (enabled: boolean) => set({ insertSpaces: enabled }),
  setLineEnding: (lineEnding: LineEnding) => set({ lineEnding }),
  setDefaultLanguage: (language: SyntaxLanguage) => set({ defaultLanguage: language }),
  resetPreferences: () => set({ ...DEFAULT_EDITOR_PREFERENCES }),
}));

import { createMMKV } from "react-native-mmkv";
import type { LineEnding, SyntaxLanguage } from "editor-engine";

export type KeyboardAccessoryBarMode = "always" | "keyboard" | "never";

export interface EditorPreferenceValues {
  directionalLockEnabled: boolean;
  insertSpaces: boolean;
  lineEnding: LineEnding;
  defaultLanguage: SyntaxLanguage;
  keyboardAccessoryBarMode: KeyboardAccessoryBarMode;
  noticeAnimationsEnabled: boolean;
  noticeAutoDismissEnabled: boolean;
}

export const DEFAULT_EDITOR_PREFERENCES: EditorPreferenceValues = {
  directionalLockEnabled: true,
  insertSpaces: true,
  lineEnding: "lf",
  defaultLanguage: "javascript",
  keyboardAccessoryBarMode: "keyboard",
  noticeAnimationsEnabled: true,
  noticeAutoDismissEnabled: true,
};

export const PREFERENCE_STORAGE_KEYS = {
  directionalLockEnabled: "editor.directionalLockEnabled",
  insertSpaces: "editor.insertSpaces",
  lineEnding: "editor.lineEnding",
  defaultLanguage: "editor.defaultLanguage",
  keyboardAccessoryBarMode: "editor.keyboardAccessoryBarMode",
  noticeAnimationsEnabled: "editor.noticeAnimationsEnabled",
  noticeAutoDismissEnabled: "editor.noticeAutoDismissEnabled",
} as const satisfies Record<keyof EditorPreferenceValues, string>;

export interface PreferenceStorage {
  getBoolean(key: string): boolean | undefined;
  getString(key: string): string | undefined;
  set(key: string, value: boolean | string): void;
  remove(key: string): void;
}

const mmkv = createMMKV({ id: "legacy-code-editor.preferences" });

export const defaultPreferenceStorage: PreferenceStorage = {
  getBoolean: (key) => mmkv.getBoolean(key),
  getString: (key) => mmkv.getString(key),
  set: (key, value) => mmkv.set(key, value),
  remove: (key) => {
    mmkv.remove(key);
  },
};

function isLineEnding(value: string | undefined): value is LineEnding {
  return value === "lf" || value === "crlf";
}

function isSyntaxLanguage(value: string | undefined): value is SyntaxLanguage {
  return value === "javascript" || value === "typescript" || value === "json";
}

function isKeyboardAccessoryBarMode(
  value: string | undefined,
): value is KeyboardAccessoryBarMode {
  return value === "always" || value === "keyboard" || value === "never";
}

function readBoolean(
  storage: PreferenceStorage,
  key: string,
  fallback: boolean,
): boolean {
  try {
    const value = storage.getBoolean(key);
    return typeof value === "boolean" ? value : fallback;
  } catch {
    return fallback;
  }
}

function readString(storage: PreferenceStorage, key: string): string | undefined {
  try {
    return storage.getString(key);
  } catch {
    return undefined;
  }
}

export function readEditorPreferences(
  storage: PreferenceStorage = defaultPreferenceStorage,
): EditorPreferenceValues {
  const lineEnding = readString(storage, PREFERENCE_STORAGE_KEYS.lineEnding);
  const defaultLanguage = readString(
    storage,
    PREFERENCE_STORAGE_KEYS.defaultLanguage,
  );
  const keyboardAccessoryBarMode = readString(
    storage,
    PREFERENCE_STORAGE_KEYS.keyboardAccessoryBarMode,
  );

  return {
    directionalLockEnabled: readBoolean(
      storage,
      PREFERENCE_STORAGE_KEYS.directionalLockEnabled,
      DEFAULT_EDITOR_PREFERENCES.directionalLockEnabled,
    ),
    insertSpaces: readBoolean(
      storage,
      PREFERENCE_STORAGE_KEYS.insertSpaces,
      DEFAULT_EDITOR_PREFERENCES.insertSpaces,
    ),
    lineEnding: isLineEnding(lineEnding)
      ? lineEnding
      : DEFAULT_EDITOR_PREFERENCES.lineEnding,
    defaultLanguage: isSyntaxLanguage(defaultLanguage)
      ? defaultLanguage
      : DEFAULT_EDITOR_PREFERENCES.defaultLanguage,
    keyboardAccessoryBarMode: isKeyboardAccessoryBarMode(keyboardAccessoryBarMode)
      ? keyboardAccessoryBarMode
      : DEFAULT_EDITOR_PREFERENCES.keyboardAccessoryBarMode,
    noticeAnimationsEnabled: readBoolean(
      storage,
      PREFERENCE_STORAGE_KEYS.noticeAnimationsEnabled,
      DEFAULT_EDITOR_PREFERENCES.noticeAnimationsEnabled,
    ),
    noticeAutoDismissEnabled: readBoolean(
      storage,
      PREFERENCE_STORAGE_KEYS.noticeAutoDismissEnabled,
      DEFAULT_EDITOR_PREFERENCES.noticeAutoDismissEnabled,
    ),
  };
}

export function saveEditorPreference<K extends keyof EditorPreferenceValues>(
  storage: PreferenceStorage,
  key: K,
  value: EditorPreferenceValues[K],
): void {
  try {
    storage.set(PREFERENCE_STORAGE_KEYS[key], value as boolean | string);
  } catch (error) {
    console.warn(`Failed to save editor preference "${key}"`, error);
  }
}

export function clearEditorPreferences(
  storage: PreferenceStorage = defaultPreferenceStorage,
): void {
  try {
    for (const key of Object.values(PREFERENCE_STORAGE_KEYS)) {
      storage.remove(key);
    }
  } catch (error) {
    console.warn("Failed to clear editor preferences", error);
  }
}

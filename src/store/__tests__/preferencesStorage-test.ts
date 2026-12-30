import {
  clearEditorPreferences,
  DEFAULT_EDITOR_PREFERENCES,
  PREFERENCE_STORAGE_KEYS,
  readEditorPreferences,
  saveEditorPreference,
  type PreferenceStorage,
} from "../preferencesStorage";

function createMemoryStorage() {
  const values = new Map<string, boolean | string>();
  const storage: PreferenceStorage & { values: Map<string, boolean | string> } = {
    values,
    getBoolean: (key) => {
      const value = values.get(key);
      return typeof value === "boolean" ? value : undefined;
    },
    getString: (key) => {
      const value = values.get(key);
      return typeof value === "string" ? value : undefined;
    },
    set: (key, value) => {
      values.set(key, value);
    },
    remove: (key) => {
      values.delete(key);
    },
  };
  return storage;
}

describe("editor preference storage", () => {
  test("returns defaults when no values are stored", () => {
    expect(readEditorPreferences(createMemoryStorage())).toEqual(
      DEFAULT_EDITOR_PREFERENCES,
    );
  });

  test("reads persisted values for every preference key", () => {
    const storage = createMemoryStorage();
    storage.set(PREFERENCE_STORAGE_KEYS.directionalLockEnabled, false);
    storage.set(PREFERENCE_STORAGE_KEYS.insertSpaces, false);
    storage.set(PREFERENCE_STORAGE_KEYS.lineEnding, "crlf");
    storage.set(PREFERENCE_STORAGE_KEYS.defaultLanguage, "json");
    storage.set(PREFERENCE_STORAGE_KEYS.keyboardAccessoryBarMode, "never");
    storage.set(PREFERENCE_STORAGE_KEYS.noticeAnimationsEnabled, false);
    storage.set(PREFERENCE_STORAGE_KEYS.noticeAutoDismissEnabled, false);
    storage.set(PREFERENCE_STORAGE_KEYS.noticeAutoDismissSeconds, "9");

    expect(readEditorPreferences(storage)).toEqual({
      directionalLockEnabled: false,
      insertSpaces: false,
      lineEnding: "crlf",
      defaultLanguage: "json",
      keyboardAccessoryBarMode: "never",
      noticeAnimationsEnabled: false,
      noticeAutoDismissEnabled: false,
      noticeAutoDismissSeconds: 9,
    });
  });

  test("falls back per field when stored values are invalid", () => {
    const storage = createMemoryStorage();
    storage.set(PREFERENCE_STORAGE_KEYS.directionalLockEnabled, false);
    storage.set(PREFERENCE_STORAGE_KEYS.insertSpaces, "not a boolean");
    storage.set(PREFERENCE_STORAGE_KEYS.lineEnding, "cr");
    storage.set(PREFERENCE_STORAGE_KEYS.defaultLanguage, "python");
    storage.set(PREFERENCE_STORAGE_KEYS.keyboardAccessoryBarMode, "sometimes");
    storage.set(PREFERENCE_STORAGE_KEYS.noticeAnimationsEnabled, "not a boolean");
    storage.set(PREFERENCE_STORAGE_KEYS.noticeAutoDismissEnabled, false);
    storage.set(PREFERENCE_STORAGE_KEYS.noticeAutoDismissSeconds, "99");

    expect(readEditorPreferences(storage)).toEqual({
      directionalLockEnabled: false,
      insertSpaces: true,
      lineEnding: "lf",
      defaultLanguage: "javascript",
      keyboardAccessoryBarMode: "keyboard",
      noticeAnimationsEnabled: true,
      noticeAutoDismissEnabled: false,
      noticeAutoDismissSeconds: 5,
    });
  });

  test("writes and clears values with the expected keys", () => {
    const storage = createMemoryStorage();

    saveEditorPreference(storage, "insertSpaces", false);
    saveEditorPreference(storage, "lineEnding", "crlf");
    saveEditorPreference(storage, "defaultLanguage", "typescript");
    saveEditorPreference(storage, "noticeAnimationsEnabled", false);
    saveEditorPreference(storage, "noticeAutoDismissEnabled", false);
    saveEditorPreference(storage, "noticeAutoDismissSeconds", 8);
    expect(storage.values).toEqual(
      new Map<string, boolean | string>([
        [PREFERENCE_STORAGE_KEYS.insertSpaces, false],
        [PREFERENCE_STORAGE_KEYS.lineEnding, "crlf"],
        [PREFERENCE_STORAGE_KEYS.defaultLanguage, "typescript"],
        [PREFERENCE_STORAGE_KEYS.noticeAnimationsEnabled, false],
        [PREFERENCE_STORAGE_KEYS.noticeAutoDismissEnabled, false],
        [PREFERENCE_STORAGE_KEYS.noticeAutoDismissSeconds, "8"],
      ]),
    );

    clearEditorPreferences(storage);
    expect(storage.values.size).toBe(0);
    expect(readEditorPreferences(storage)).toEqual(DEFAULT_EDITOR_PREFERENCES);
  });

  test("falls back and warns when storage operations throw", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const brokenStorage: PreferenceStorage = {
      getBoolean: () => {
        throw new Error("read failed");
      },
      getString: () => {
        throw new Error("read failed");
      },
      set: () => {
        throw new Error("write failed");
      },
      remove: () => {
        throw new Error("remove failed");
      },
    };

    expect(readEditorPreferences(brokenStorage)).toEqual(DEFAULT_EDITOR_PREFERENCES);
    expect(() =>
      saveEditorPreference(brokenStorage, "insertSpaces", false),
    ).not.toThrow();
    expect(() => clearEditorPreferences(brokenStorage)).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(2);

    warn.mockRestore();
  });
});

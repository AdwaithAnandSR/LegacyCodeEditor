import type { PreferenceStorage } from "../preferencesStorage";
import {
  createEditorPreferencesStore,
  DEFAULT_EDITOR_PREFERENCES,
  useEditorPreferences,
} from "../useEditorPreferences";

function createMemoryStorage(): PreferenceStorage {
  const values = new Map<string, boolean | string>();
  return {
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
}

beforeEach(() => {
  useEditorPreferences.getState().resetPreferences();
});

afterEach(() => {
  useEditorPreferences.getState().resetPreferences();
});

describe("editor preferences", () => {
  test("starts with safe defaults", () => {
    expect(useEditorPreferences.getState()).toMatchObject(DEFAULT_EDITOR_PREFERENCES);
  });

  test("updates each preference and resets to defaults", () => {
    const store = useEditorPreferences.getState();
    store.setDirectionalLockEnabled(false);
    store.setInsertSpaces(false);
    store.setLineEnding("crlf");
    store.setDefaultLanguage("json");
    store.setKeyboardAccessoryBarMode("never");
    store.setNoticeAnimationsEnabled(false);
    store.setNoticeAutoDismissEnabled(false);
    store.setNoticeAutoDismissSeconds(9);

    expect(useEditorPreferences.getState()).toMatchObject({
      directionalLockEnabled: false,
      insertSpaces: false,
      lineEnding: "crlf",
      defaultLanguage: "json",
      keyboardAccessoryBarMode: "never",
      noticeAnimationsEnabled: false,
      noticeAutoDismissEnabled: false,
      noticeAutoDismissSeconds: 9,
    });

    useEditorPreferences.getState().resetPreferences();
    expect(useEditorPreferences.getState()).toMatchObject(DEFAULT_EDITOR_PREFERENCES);
  });

  test("clamps the notice auto-dismiss delay to the supported range", () => {
    const store = useEditorPreferences.getState();
    store.setNoticeAutoDismissSeconds(1);
    expect(useEditorPreferences.getState().noticeAutoDismissSeconds).toBe(2);
    store.setNoticeAutoDismissSeconds(40);
    expect(useEditorPreferences.getState().noticeAutoDismissSeconds).toBe(12);
    store.setNoticeAutoDismissSeconds(7.4);
    expect(useEditorPreferences.getState().noticeAutoDismissSeconds).toBe(7);
  });

  test("restores persisted preferences into a new store instance", () => {
    const storage = createMemoryStorage();
    const firstSession = createEditorPreferencesStore(storage);
    firstSession.getState().setDirectionalLockEnabled(false);
    firstSession.getState().setInsertSpaces(false);
    firstSession.getState().setLineEnding("crlf");
    firstSession.getState().setDefaultLanguage("typescript");
    firstSession.getState().setKeyboardAccessoryBarMode("always");
    firstSession.getState().setNoticeAnimationsEnabled(false);
    firstSession.getState().setNoticeAutoDismissEnabled(false);
    firstSession.getState().setNoticeAutoDismissSeconds(11);

    const secondSession = createEditorPreferencesStore(storage);
    expect(secondSession.getState()).toMatchObject({
      directionalLockEnabled: false,
      insertSpaces: false,
      lineEnding: "crlf",
      defaultLanguage: "typescript",
      keyboardAccessoryBarMode: "always",
      noticeAnimationsEnabled: false,
      noticeAutoDismissEnabled: false,
      noticeAutoDismissSeconds: 11,
    });

    secondSession.getState().resetPreferences();
    const afterReset = createEditorPreferencesStore(storage);
    expect(afterReset.getState()).toMatchObject(DEFAULT_EDITOR_PREFERENCES);
  });

  test("default store persists changes through the MMKV-backed storage", () => {
    useEditorPreferences.getState().setInsertSpaces(false);
    useEditorPreferences.getState().setLineEnding("crlf");
    useEditorPreferences.getState().setNoticeAutoDismissEnabled(false);
    useEditorPreferences.getState().setNoticeAutoDismissSeconds(8);

    const reloaded = createEditorPreferencesStore();
    expect(reloaded.getState()).toMatchObject({
      insertSpaces: false,
      lineEnding: "crlf",
      directionalLockEnabled: true,
      defaultLanguage: "javascript",
      keyboardAccessoryBarMode: "keyboard",
      noticeAnimationsEnabled: true,
      noticeAutoDismissEnabled: false,
      noticeAutoDismissSeconds: 8,
    });

    useEditorPreferences.getState().resetPreferences();
    expect(createEditorPreferencesStore().getState()).toMatchObject(
      DEFAULT_EDITOR_PREFERENCES,
    );
  });
});

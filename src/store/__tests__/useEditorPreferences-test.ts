import {
  DEFAULT_EDITOR_PREFERENCES,
  useEditorPreferences,
} from "../useEditorPreferences";

beforeEach(() => {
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

    expect(useEditorPreferences.getState()).toMatchObject({
      directionalLockEnabled: false,
      insertSpaces: false,
      lineEnding: "crlf",
      defaultLanguage: "json",
    });

    useEditorPreferences.getState().resetPreferences();
    expect(useEditorPreferences.getState()).toMatchObject(DEFAULT_EDITOR_PREFERENCES);
  });
});

import { useEffect } from "react";
import {
  Alert,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { router } from "expo-router";
import {
  KeyboardAwareScrollView,
  KeyboardController,
} from "react-native-keyboard-controller";
import type { LineEnding, SyntaxLanguage } from "editor-engine";

import {
  GestureOptionSelector,
  type GestureOptionSelectorOption,
} from "@/components/GestureOptionSelector";
import {
  useEditorPreferences,
  type KeyboardAccessoryBarMode,
} from "@/store/useEditorPreferences";
import { documentStore } from "@/workspace/documentStore";
import { languageDisplayName } from "@/workspace/languages";

const KEYBOARD_ACCESSORY_BAR_OPTIONS: readonly GestureOptionSelectorOption<KeyboardAccessoryBarMode>[] =
  [
    { value: "always", label: "Always", weight: 0.8 },
    { value: "keyboard", label: "While keyboard active", weight: 1.65 },
    { value: "never", label: "Never", weight: 0.75 },
  ];

const LINE_ENDING_OPTIONS: readonly GestureOptionSelectorOption<LineEnding>[] = [
  { value: "lf", label: "LF", description: "Unix / macOS / Linux" },
  { value: "crlf", label: "CRLF", description: "Windows" },
];

const LANGUAGE_OPTIONS: readonly GestureOptionSelectorOption<SyntaxLanguage>[] = [
  { value: "javascript", label: languageDisplayName("javascript") },
  { value: "typescript", label: languageDisplayName("typescript") },
  { value: "json", label: languageDisplayName("json") },
];

function syncOpenDocuments() {
  const preferences = useEditorPreferences.getState();
  documentStore.getState().applyPreferences({
    insertSpaces: preferences.insertSpaces,
    lineEnding: preferences.lineEnding,
  });
}

export default function SettingsScreen() {
  const directionalLockEnabled = useEditorPreferences(
    (state) => state.directionalLockEnabled,
  );
  const insertSpaces = useEditorPreferences((state) => state.insertSpaces);
  const lineEnding = useEditorPreferences((state) => state.lineEnding);
  const defaultLanguage = useEditorPreferences((state) => state.defaultLanguage);
  const keyboardAccessoryBarMode = useEditorPreferences(
    (state) => state.keyboardAccessoryBarMode,
  );
  const noticeAnimationsEnabled = useEditorPreferences(
    (state) => state.noticeAnimationsEnabled,
  );
  const noticeAutoDismissEnabled = useEditorPreferences(
    (state) => state.noticeAutoDismissEnabled,
  );

  useEffect(() => {
    void KeyboardController.dismiss();
  }, []);

  const handleDirectionalLock = (enabled: boolean) => {
    useEditorPreferences.getState().setDirectionalLockEnabled(enabled);
  };

  const handleKeyboardAccessoryBarMode = (mode: KeyboardAccessoryBarMode) => {
    useEditorPreferences.getState().setKeyboardAccessoryBarMode(mode);
  };

  const handleInsertSpaces = (enabled: boolean) => {
    useEditorPreferences.getState().setInsertSpaces(enabled);
    syncOpenDocuments();
  };

  const handleLineEnding = (value: LineEnding) => {
    useEditorPreferences.getState().setLineEnding(value);
    syncOpenDocuments();
  };

  const handleDefaultLanguage = (language: SyntaxLanguage) => {
    useEditorPreferences.getState().setDefaultLanguage(language);
  };

  const handleNoticeAnimations = (enabled: boolean) => {
    useEditorPreferences.getState().setNoticeAnimationsEnabled(enabled);
  };

  const handleNoticeAutoDismiss = (enabled: boolean) => {
    useEditorPreferences.getState().setNoticeAutoDismissEnabled(enabled);
  };

  const handleReset = () => {
    Alert.alert("Reset settings", "Restore all editor settings to their defaults?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Reset",
        style: "destructive",
        onPress: () => {
          useEditorPreferences.getState().resetPreferences();
          syncOpenDocuments();
        },
      },
    ]);
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <StatusBar style="light" />

      <View style={styles.header}>
        <Pressable
          style={styles.backButton}
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <Text style={styles.backLabel}>‹ Back</Text>
        </Pressable>
        <Text style={styles.headerTitle}>Settings</Text>
        <View style={styles.headerSpacer} />
      </View>

      <KeyboardAwareScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        bottomOffset={24}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <Text style={styles.sectionLabel}>Editing</Text>
        <View style={styles.card}>
          <SettingSwitch
            title="Insert spaces"
            subtitle="Indent with spaces instead of tab characters."
            value={insertSpaces}
            onValueChange={handleInsertSpaces}
          />
          <View style={styles.divider} />
          <SettingSwitch
            title="Directional scroll lock"
            subtitle="Lock horizontal or vertical panning once a scroll gesture starts."
            value={directionalLockEnabled}
            onValueChange={handleDirectionalLock}
          />
          <View style={styles.divider} />
          <Text style={styles.optionTitle}>Keyboard accessory bar</Text>
          <GestureOptionSelector
            options={KEYBOARD_ACCESSORY_BAR_OPTIONS}
            value={keyboardAccessoryBarMode}
            onChange={handleKeyboardAccessoryBarMode}
            accessibilityLabel="Keyboard accessory bar visibility"
          />
          
        </View>

        <Text style={styles.sectionLabel}>Line endings</Text>
        <View style={styles.card}>
          <Text style={styles.optionTitle}>New line character</Text>
          <GestureOptionSelector
            options={LINE_ENDING_OPTIONS}
            value={lineEnding}
            onChange={handleLineEnding}
            accessibilityLabel="New line character"
          />
          <Text style={styles.hint}>
            Applied to open documents when changed, and to newly created documents.
          </Text>
        </View>

        <Text style={styles.sectionLabel}>New files</Text>
        <View style={styles.card}>
          <Text style={styles.optionTitle}>Default syntax language</Text>
          <GestureOptionSelector
            options={LANGUAGE_OPTIONS}
            value={defaultLanguage}
            onChange={handleDefaultLanguage}
            accessibilityLabel="Default syntax language"
          />
          <Text style={styles.hint}>
            Used for new untitled files. Opened files detect their language from the
            extension.
          </Text>
        </View>

        <Text style={styles.sectionLabel}>Workspace notices</Text>
        <View style={styles.card}>
          <SettingSwitch
            title="Animate notices"
            subtitle="Slide and fade workspace explorer notices in and out."
            value={noticeAnimationsEnabled}
            onValueChange={handleNoticeAnimations}
          />
          <View style={styles.divider} />
          <SettingSwitch
            title="Auto-dismiss notices"
            subtitle="Hide workspace explorer notices automatically after 5 seconds."
            value={noticeAutoDismissEnabled}
            onValueChange={handleNoticeAutoDismiss}
          />
        </View>

        <Pressable
          style={styles.resetButton}
          onPress={handleReset}
          accessibilityRole="button"
        >
          <Text style={styles.resetLabel}>Reset to defaults</Text>
        </Pressable>

        <Text style={styles.footer}>
          Settings are saved on this device and take effect immediately in the editor.
        </Text>
      </KeyboardAwareScrollView>
    </SafeAreaView>
  );
}

function SettingSwitch({
  title,
  subtitle,
  value,
  onValueChange,
}: {
  title: string;
  subtitle: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
}) {
  return (
    <View style={styles.settingRow}>
      <View style={styles.settingText}>
        <Text style={styles.settingTitle}>{title}</Text>
        <Text style={styles.settingSubtitle}>{subtitle}</Text>
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        trackColor={{ false: "#3A3A3D", true: "#0E7AD4" }}
        thumbColor="#F2F2F2"
        ios_backgroundColor="#3A3A3D"
        accessibilityLabel={title}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: "#1E1E1E",
  },
  scroll: {
    flex: 1,
  },
  header: {
    height: 48,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    backgroundColor: "#252526",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#333",
  },
  backButton: {
    width: 80,
    paddingVertical: 8,
  },
  backLabel: {
    color: "#4FA3E8",
    fontSize: 15,
    fontWeight: "500",
  },
  headerTitle: {
    flex: 1,
    color: "#E6E6E6",
    fontSize: 16,
    fontWeight: "600",
    textAlign: "center",
  },
  headerSpacer: {
    width: 80,
  },
  content: {
    padding: 14,
    paddingBottom: 28,
  },
  sectionLabel: {
    color: "#8C8C8C",
    fontSize: 12,
    fontWeight: "600",
    textTransform: "uppercase",
    letterSpacing: 0.7,
    marginTop: 6,
    marginBottom: 8,
    marginLeft: 2,
  },
  card: {
    backgroundColor: "#252526",
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#3A3A3D",
    padding: 14,
    marginBottom: 16,
  },
  settingRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  settingText: {
    flex: 1,
    marginRight: 12,
  },
  settingTitle: {
    color: "#E6E6E6",
    fontSize: 15,
    fontWeight: "500",
  },
  settingSubtitle: {
    color: "#8C8C8C",
    fontSize: 12,
    lineHeight: 17,
    marginTop: 2,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: "#3A3A3D",
    marginVertical: 14,
  },
  optionTitle: {
    color: "#E6E6E6",
    fontSize: 15,
    fontWeight: "500",
    marginBottom: 10,
  },
  hint: {
    color: "#8C8C8C",
    fontSize: 12,
    lineHeight: 17,
    marginTop: 10,
  },
  resetButton: {
    alignSelf: "center",
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 8,
    backgroundColor: "#2D2D30",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#4A4A4D",
    marginTop: 4,
  },
  resetLabel: {
    color: "#F48771",
    fontSize: 14,
    fontWeight: "600",
  },
  footer: {
    color: "#6F6F6F",
    fontSize: 11,
    textAlign: "center",
    marginTop: 14,
  },
});

import { useEffect, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { router } from "expo-router";
import {
  KeyboardAwareScrollView,
  KeyboardController,
} from "react-native-keyboard-controller";
import Animated, {
  FadeIn,
  FadeInDown,
  ReduceMotion,
} from "react-native-reanimated";
import { BottomSheet, Host, Slider } from "@expo/ui";
import type { LineEnding, SyntaxLanguage } from "editor-engine";

import {
  GestureOptionSelector,
  type GestureOptionSelectorOption,
} from "@/components/GestureOptionSelector";
import { GestureSwitch } from "@/components/GestureSwitch";
import {
  NOTICE_AUTO_DISMISS_MAX_SECONDS,
  NOTICE_AUTO_DISMISS_MIN_SECONDS,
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

const SECTION_ACCENTS = {
  editing: "#4FA3E8",
  lineEndings: "#E0A45C",
  newFiles: "#C586C0",
  notices: "#E5C07B",
  reset: "#F48771",
} as const;

function syncOpenDocuments() {
  const preferences = useEditorPreferences.getState();
  documentStore.getState().applyPreferences({
    insertSpaces: preferences.insertSpaces,
    lineEnding: preferences.lineEnding,
  });
}

export default function SettingsScreen() {
  const insets = useSafeAreaInsets();
  const [resetSheetVisible, setResetSheetVisible] = useState(false);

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
  const noticeAutoDismissSeconds = useEditorPreferences(
    (state) => state.noticeAutoDismissSeconds,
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

  const handleNoticeAutoDismissSeconds = (seconds: number) => {
    useEditorPreferences.getState().setNoticeAutoDismissSeconds(seconds);
  };

  const handleConfirmReset = () => {
    useEditorPreferences.getState().resetPreferences();
    syncOpenDocuments();
    setResetSheetVisible(false);
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <StatusBar style="light" />

      <View style={styles.header}>
        <Pressable
          style={({ pressed }) => [
            styles.backButton,
            pressed && styles.backButtonPressed,
          ]}
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <Text style={styles.backLabel}>‹ Back</Text>
        </Pressable>
        <Text style={styles.headerTitle} accessibilityRole="header">
          Settings
        </Text>
        <View style={styles.headerSpacer} />
      </View>

      <KeyboardAwareScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        bottomOffset={24}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <SettingsSection
          title="Editing"
          accent={SECTION_ACCENTS.editing}
          index={0}
        >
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
        </SettingsSection>

        <SettingsSection
          title="Line endings"
          accent={SECTION_ACCENTS.lineEndings}
          index={1}
        >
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
        </SettingsSection>

        <SettingsSection
          title="New files"
          accent={SECTION_ACCENTS.newFiles}
          index={2}
        >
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
        </SettingsSection>

        <SettingsSection
          title="Workspace notices"
          accent={SECTION_ACCENTS.notices}
          index={3}
        >
          <SettingSwitch
            title="Animate notices"
            subtitle="Slide and fade workspace explorer notices in and out."
            value={noticeAnimationsEnabled}
            onValueChange={handleNoticeAnimations}
          />
          <View style={styles.divider} />
          <SettingSwitch
            title="Auto-dismiss notices"
            subtitle="Hide workspace explorer notices automatically."
            value={noticeAutoDismissEnabled}
            onValueChange={handleNoticeAutoDismiss}
          />
          <View style={styles.divider} />
          <View
            style={[
              styles.sliderHeader,
              !noticeAutoDismissEnabled && styles.controlDisabled,
            ]}
          >
            <View style={styles.settingText}>
              <Text style={styles.settingTitle}>Auto-dismiss delay</Text>
              <Text style={styles.settingSubtitle}>
                How long notices stay visible before dismissing.
              </Text>
            </View>
            <View style={styles.valueBadge}>
              <Text style={styles.valueBadgeText}>
                {noticeAutoDismissSeconds}s
              </Text>
            </View>
          </View>
          <View
            style={[
              styles.sliderHostWrap,
              !noticeAutoDismissEnabled && styles.controlDisabled,
            ]}
          >
            <Host
              matchContents={{ vertical: true }}
              colorScheme="dark"
              seedColor="#0E7AD4"
              style={styles.sliderHost}
            >
              <Slider
                value={noticeAutoDismissSeconds}
                min={NOTICE_AUTO_DISMISS_MIN_SECONDS}
                max={NOTICE_AUTO_DISMISS_MAX_SECONDS}
                step={1}
                disabled={!noticeAutoDismissEnabled}
                onValueChange={handleNoticeAutoDismissSeconds}
                testID="notice-auto-dismiss-slider"
              />
            </Host>
            <View style={styles.sliderRange}>
              <Text style={styles.sliderRangeLabel}>
                {NOTICE_AUTO_DISMISS_MIN_SECONDS}s
              </Text>
              <Text style={styles.sliderRangeLabel}>
                {NOTICE_AUTO_DISMISS_MAX_SECONDS}s
              </Text>
            </View>
          </View>
        </SettingsSection>

        <Animated.View
          entering={FadeInDown.delay(220)
            .duration(260)
            .reduceMotion(ReduceMotion.System)}
        >
          <Pressable
            style={({ pressed }) => [
              styles.resetButton,
              pressed && styles.resetButtonPressed,
            ]}
            onPress={() => setResetSheetVisible(true)}
            accessibilityRole="button"
          >
            <View
              style={[
                styles.resetIcon,
                { backgroundColor: SECTION_ACCENTS.reset },
              ]}
            />
            <Text style={styles.resetLabel}>Reset to defaults</Text>
          </Pressable>
        </Animated.View>

        <Text style={styles.footer}>
          Settings are saved on this device and take effect immediately in the editor.
        </Text>
      </KeyboardAwareScrollView>

      <BottomSheet
        isPresented={resetSheetVisible}
        onDismiss={() => setResetSheetVisible(false)}
        showDragIndicator
        containerColor="#252526"
        contentColor="#E6E6E6"
        contentPadding={{
          top: 6,
          bottom: Math.max(insets.bottom, 16) + 12,
          left: 20,
          right: 20,
        }}
      >
        <Animated.View
          entering={FadeIn.duration(180).reduceMotion(ReduceMotion.System)}
          style={styles.sheet}
        >
          <Text style={styles.sheetTitle}>Reset settings?</Text>
          <Text style={styles.sheetDescription}>
            Restore all editor settings to their defaults? Open documents will use
            the default indentation and line ending.
          </Text>
          <View style={styles.sheetActions}>
            <Pressable
              style={({ pressed }) => [
                styles.sheetButton,
                styles.sheetCancelButton,
                pressed && styles.sheetButtonPressed,
              ]}
              onPress={() => setResetSheetVisible(false)}
              accessibilityRole="button"
            >
              <Text style={styles.sheetCancelLabel}>Cancel</Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [
                styles.sheetButton,
                styles.sheetResetButton,
                pressed && styles.sheetButtonPressed,
              ]}
              onPress={handleConfirmReset}
              accessibilityRole="button"
            >
              <Text style={styles.sheetResetLabel}>Reset</Text>
            </Pressable>
          </View>
        </Animated.View>
      </BottomSheet>
    </SafeAreaView>
  );
}

function SettingsSection({
  title,
  accent,
  index,
  children,
}: {
  title: string;
  accent: string;
  index: number;
  children: ReactNode;
}) {
  return (
    <Animated.View
      entering={FadeInDown.delay(index * 55)
        .duration(260)
        .reduceMotion(ReduceMotion.System)}
      style={styles.section}
    >
      <View style={styles.sectionHeader}>
        <View style={[styles.sectionAccent, { backgroundColor: accent }]} />
        <Text style={styles.sectionLabel}>{title}</Text>
      </View>
      <View style={styles.card}>{children}</View>
    </Animated.View>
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
      <GestureSwitch
        value={value}
        onValueChange={onValueChange}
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
    backgroundColor: "#232326",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#343438",
  },
  backButton: {
    width: 80,
    paddingVertical: 8,
    borderRadius: 8,
  },
  backButtonPressed: {
    opacity: 0.65,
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
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 32,
  },
  section: {
    marginBottom: 18,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginLeft: 2,
    marginBottom: 8,
  },
  sectionAccent: {
    width: 3,
    height: 12,
    borderRadius: 2,
  },
  sectionLabel: {
    color: "#9A9AA2",
    fontSize: 11,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.9,
  },
  card: {
    backgroundColor: "#252526",
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#3A3A3F",
    padding: 16,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.16,
    shadowRadius: 10,
    elevation: 2,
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
    color: "#8C8C94",
    fontSize: 12,
    lineHeight: 17,
    marginTop: 2,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: "#3A3A3F",
    marginVertical: 16,
  },
  optionTitle: {
    color: "#E6E6E6",
    fontSize: 15,
    fontWeight: "500",
    marginBottom: 12,
  },
  hint: {
    color: "#8C8C94",
    fontSize: 12,
    lineHeight: 17,
    marginTop: 12,
  },
  sliderHeader: {
    flexDirection: "row",
    alignItems: "center",
  },
  valueBadge: {
    minWidth: 42,
    alignItems: "center",
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: "rgba(14, 122, 212, 0.16)",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(79, 163, 232, 0.42)",
  },
  valueBadgeText: {
    color: "#8CC8FF",
    fontSize: 12,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  controlDisabled: {
    opacity: 0.5,
  },
  sliderHostWrap: {
    marginTop: 8,
  },
  sliderHost: {
    width: "100%",
  },
  sliderRange: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 2,
    paddingHorizontal: 2,
  },
  sliderRangeLabel: {
    color: "#6F6F77",
    fontSize: 11,
    fontVariant: ["tabular-nums"],
  },
  resetButton: {
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 10,
    backgroundColor: "#2B2B2F",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#4A4A50",
  },
  resetButtonPressed: {
    backgroundColor: "#34343A",
    transform: [{ scale: 0.98 }],
  },
  resetIcon: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  resetLabel: {
    color: "#F48771",
    fontSize: 14,
    fontWeight: "600",
  },
  footer: {
    color: "#6F6F77",
    fontSize: 11,
    textAlign: "center",
    marginTop: 16,
    lineHeight: 16,
  },
  sheet: {
    paddingTop: 8,
  },
  sheetTitle: {
    color: "#F0F0F2",
    fontSize: 19,
    fontWeight: "700",
  },
  sheetDescription: {
    color: "#A6A6AE",
    fontSize: 13,
    lineHeight: 19,
    marginTop: 8,
  },
  sheetActions: {
    flexDirection: "row",
    gap: 10,
    marginTop: 22,
  },
  sheetButton: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  sheetButtonPressed: {
    opacity: 0.72,
    transform: [{ scale: 0.98 }],
  },
  sheetCancelButton: {
    backgroundColor: "#2D2D32",
    borderColor: "#46464C",
  },
  sheetCancelLabel: {
    color: "#E6E6E6",
    fontSize: 14,
    fontWeight: "600",
  },
  sheetResetButton: {
    backgroundColor: "rgba(244, 135, 113, 0.14)",
    borderColor: "rgba(244, 135, 113, 0.45)",
  },
  sheetResetLabel: {
    color: "#F48771",
    fontSize: 14,
    fontWeight: "600",
  },
});

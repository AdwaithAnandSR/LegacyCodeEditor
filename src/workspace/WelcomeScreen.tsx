import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

export interface WelcomeScreenProps {
  busy: boolean;
  onNewFile: () => void;
  onOpenFile: () => void;
  onOpenFolder: () => void;
  onOpenAppDocuments: () => void;
}

interface WelcomeActionProps {
  label: string;
  description: string;
  onPress: () => void;
  disabled?: boolean;
  primary?: boolean;
  loading?: boolean;
}

function WelcomeAction({
  label,
  description,
  onPress,
  disabled,
  primary,
  loading,
}: WelcomeActionProps) {
  return (
    <Pressable
      style={({ pressed }) => [
        styles.action,
        primary && styles.actionPrimary,
        disabled && styles.actionDisabled,
        pressed && !disabled && styles.actionPressed,
      ]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={description}
    >
      <View style={styles.actionTextWrap}>
        <Text style={[styles.actionLabel, primary && styles.actionPrimaryLabel]}>
          {label}
        </Text>
        <Text style={[styles.actionDescription, primary && styles.actionPrimaryDescription]}>
          {description}
        </Text>
      </View>
      {loading ? <ActivityIndicator size="small" color="#FFFFFF" /> : null}
    </Pressable>
  );
}

export function WelcomeScreen({
  busy,
  onNewFile,
  onOpenFile,
  onOpenFolder,
  onOpenAppDocuments,
}: WelcomeScreenProps) {
  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.badge}>
        <Text style={styles.badgeText}>{"</>"}</Text>
      </View>
      <Text style={styles.title}>LegacyCodeEditor</Text>
      <Text style={styles.subtitle}>
        No file is open. Create a new file, open one from your device, or browse
        your projects.
      </Text>

      <View style={styles.actions}>
        <WelcomeAction
          label="New File"
          description="Start a new untitled document"
          onPress={onNewFile}
          disabled={busy}
          primary
        />
        <WelcomeAction
          label="Open File"
          description="Pick a file from this device"
          onPress={onOpenFile}
          disabled={busy}
          loading={busy}
        />
        <WelcomeAction
          label="Open Folder"
          description="Add a project folder to the explorer"
          onPress={onOpenFolder}
          disabled={busy}
        />
        <WelcomeAction
          label="App Documents"
          description="Browse files saved inside the app"
          onPress={onOpenAppDocuments}
          disabled={busy}
        />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: {
    flex: 1,
    backgroundColor: "#1E1E1E",
  },
  content: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 28,
    paddingVertical: 32,
  },
  badge: {
    width: 64,
    height: 64,
    borderRadius: 16,
    backgroundColor: "#252526",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#3F3F46",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 18,
  },
  badgeText: {
    color: "#4FA3E8",
    fontSize: 22,
    fontWeight: "700",
  },
  title: {
    color: "#E6E6E6",
    fontSize: 22,
    fontWeight: "700",
    textAlign: "center",
  },
  subtitle: {
    color: "#9A9A9A",
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
    marginTop: 8,
    maxWidth: 320,
  },
  actions: {
    alignSelf: "stretch",
    maxWidth: 420,
    width: "100%",
    marginTop: 28,
    gap: 10,
  },
  action: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#252526",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#3C3C3C",
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 13,
  },
  actionPrimary: {
    backgroundColor: "#0E7AD4",
    borderColor: "#0E7AD4",
  },
  actionPressed: {
    opacity: 0.8,
  },
  actionDisabled: {
    opacity: 0.5,
  },
  actionTextWrap: {
    flex: 1,
    minWidth: 0,
  },
  actionLabel: {
    color: "#EEEEEE",
    fontSize: 15,
    fontWeight: "600",
  },
  actionPrimaryLabel: {
    color: "#FFFFFF",
  },
  actionDescription: {
    color: "#9A9A9A",
    fontSize: 12,
    lineHeight: 16,
    marginTop: 2,
  },
  actionPrimaryDescription: {
    color: "#D6EAF8",
  },
});

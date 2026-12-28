import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { StatusBar } from "expo-status-bar";
import type { SyntaxLanguage } from "editor-engine";

import { EditorCanvas, EditorStateManager } from "@/editor";
import { ActionSheetModal } from "@/workspace/ActionSheetModal";
import { SaveNameModal } from "@/workspace/SaveNameModal";
import {
  exportTextDocument,
  formatFileSize,
  getErrorMessage,
  pickTextDocument,
  saveTextDocumentAs,
  utf8ByteLength,
  writeTextToUri,
} from "@/workspace/fileService";
import { detectLanguageFromFilename, languageDisplayName } from "@/workspace/languages";
import { SAMPLE_CODE, SAMPLE_DOCUMENT_NAME } from "@/workspace/sampleDocument";

interface DocumentMetadata {
  title: string;
  uri: string | null;
  language: SyntaxLanguage;
}

interface StatusMessage {
  kind: "info" | "error";
  message: string;
}

interface SaveModalState {
  mode: "save" | "saveAs";
  initialName: string;
}

const INITIAL_DOCUMENT: DocumentMetadata = {
  title: SAMPLE_DOCUMENT_NAME,
  uri: null,
  language: "typescript",
};

export default function EditorScreen() {
  const [stateManager, setStateManager] = useState<EditorStateManager | null>(null);
  const [document, setDocument] = useState<DocumentMetadata>(INITIAL_DOCUMENT);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<StatusMessage | null>(null);
  const [actionsVisible, setActionsVisible] = useState(false);
  const [saveModal, setSaveModal] = useState<SaveModalState | null>(null);

  useEffect(() => {
    let sm: EditorStateManager | null = null;
    const timer = setTimeout(() => {
      sm = new EditorStateManager();
      sm.setLanguage(INITIAL_DOCUMENT.language);
      sm.loadContent(SAMPLE_CODE);
      sm.markSaved();
      sm.setOnDocumentChange(() => {
        if (sm) setDirty(sm.isModified());
      });
      setStateManager(sm);
    }, 0);
    return () => {
      clearTimeout(timer);
      sm?.setOnDocumentChange(null);
      sm?.dispose();
    };
  }, []);

  useEffect(() => {
    if (!status || status.kind !== "info") return;
    const timer = setTimeout(() => setStatus(null), 3500);
    return () => clearTimeout(timer);
  }, [status]);

  const performOpen = useCallback(async () => {
    if (!stateManager) return;
    setBusy(true);
    try {
      const picked = await pickTextDocument();
      if (!picked) return;
      const language = detectLanguageFromFilename(picked.name);
      stateManager.loadContent(picked.content);
      stateManager.setLanguage(language);
      stateManager.markSaved();
      setDocument({ title: picked.name, uri: picked.uri, language });
      setDirty(false);
      setStatus({
        kind: "info",
        message: `Opened ${picked.name} (${formatFileSize(picked.size)})`,
      });
    } catch (error) {
      setStatus({
        kind: "error",
        message: getErrorMessage(error, "Could not open the file."),
      });
    } finally {
      setBusy(false);
    }
  }, [stateManager]);

  const handleOpen = useCallback(() => {
    if (!stateManager || busy) return;
    if (dirty) {
      Alert.alert("Unsaved changes", "Discard changes and open another file?", [
        { text: "Cancel", style: "cancel" },
        {
          text: "Discard",
          style: "destructive",
          onPress: () => {
            void performOpen();
          },
        },
      ]);
      return;
    }
    void performOpen();
  }, [stateManager, busy, dirty, performOpen]);

  const handleSave = useCallback(() => {
    if (!stateManager || busy) return;
    if (!document.uri) {
      setSaveModal({ mode: "save", initialName: document.title });
      return;
    }
    setBusy(true);
    try {
      const content = stateManager.getContent();
      writeTextToUri(document.uri, content);
      stateManager.markSaved();
      setDirty(false);
      setStatus({
        kind: "info",
        message: `Saved ${document.title} (${formatFileSize(utf8ByteLength(content))})`,
      });
    } catch (error) {
      setStatus({
        kind: "error",
        message: getErrorMessage(error, "Could not save the file."),
      });
    } finally {
      setBusy(false);
    }
  }, [stateManager, busy, document.uri, document.title]);

  const handleSaveName = useCallback(
    (name: string) => {
      if (!stateManager || busy || !saveModal) return;
      setBusy(true);
      try {
        const content = stateManager.getContent();
        const saved = saveTextDocumentAs(name, content, document.language);
        const language = detectLanguageFromFilename(saved.name);
        if (language !== document.language) {
          stateManager.setLanguage(language);
        }
        stateManager.markSaved();
        setDocument({ title: saved.name, uri: saved.uri, language });
        setDirty(false);
        setSaveModal(null);
        setStatus({
          kind: "info",
          message: `Saved ${saved.name} (${formatFileSize(saved.size)})`,
        });
      } catch (error) {
        Alert.alert(
          "Couldn't save file",
          getErrorMessage(error, "Could not save the file."),
        );
      } finally {
        setBusy(false);
      }
    },
    [stateManager, busy, saveModal, document.language],
  );

  const handleExport = useCallback(async () => {
    if (!stateManager || busy) return;
    setBusy(true);
    try {
      const content = stateManager.getContent();
      await exportTextDocument(document.title, content, document.language);
      setStatus({ kind: "info", message: `Exported ${document.title}` });
    } catch (error) {
      setStatus({
        kind: "error",
        message: getErrorMessage(error, "Could not share the file."),
      });
    } finally {
      setBusy(false);
    }
  }, [stateManager, busy, document.title, document.language]);

  const actions = [
    {
      label: "Save As…",
      onPress: () => {
        setActionsVisible(false);
        setSaveModal({ mode: "saveAs", initialName: document.title });
      },
    },
    {
      label: "Export / Share…",
      onPress: () => {
        setActionsVisible(false);
        void handleExport();
      },
    },
  ];

  const subtitle = dirty
    ? "Unsaved changes"
    : document.uri
      ? `${languageDisplayName(document.language)} · saved`
      : `${languageDisplayName(document.language)} · not saved yet`;

  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaView style={styles.safe} edges={["top"]}>
        <StatusBar style="light" />

        <View style={styles.header}>
          <View style={styles.titleWrap}>
            <View style={styles.titleRow}>
              <Text style={styles.headerTitle} numberOfLines={1}>
                {document.title}
              </Text>
              {dirty ? <View style={styles.dirtyDot} /> : null}
            </View>
            <Text style={styles.headerSubtitle} numberOfLines={1}>
              {subtitle}
            </Text>
          </View>
          <View style={styles.headerActions}>
            {busy ? <ActivityIndicator size="small" color="#CCCCCC" /> : null}
            <HeaderButton label="Open" onPress={handleOpen} disabled={busy} />
            <HeaderButton label="Save" onPress={handleSave} disabled={busy} />
            <HeaderButton
              label="⋯"
              accessibilityLabel="More file actions"
              onPress={() => setActionsVisible(true)}
              disabled={busy}
            />
          </View>
        </View>

        {status ? (
          <View
            style={[
              styles.statusBanner,
              status.kind === "error" ? styles.statusError : styles.statusInfo,
            ]}
          >
            <Text
              style={[
                styles.statusText,
                status.kind === "error" ? styles.statusErrorText : styles.statusInfoText,
              ]}
              numberOfLines={2}
            >
              {status.message}
            </Text>
            <Pressable
              onPress={() => setStatus(null)}
              hitSlop={10}
              accessibilityLabel="Dismiss message"
            >
              <Text style={styles.statusDismiss}>✕</Text>
            </Pressable>
          </View>
        ) : null}

        {stateManager ? (
          <View style={styles.editorContainer}>
            <EditorCanvas stateManager={stateManager} />
          </View>
        ) : (
          <View style={styles.loading}>
            <ActivityIndicator color="#CCCCCC" />
          </View>
        )}

        {saveModal ? (
          <SaveNameModal
            key={`${saveModal.mode}:${saveModal.initialName}`}
            visible
            title={saveModal.mode === "saveAs" ? "Save As" : "Save File"}
            initialName={saveModal.initialName}
            confirmLabel={saveModal.mode === "saveAs" ? "Save As" : "Save"}
            submitting={busy}
            onCancel={() => {
              if (!busy) setSaveModal(null);
            }}
            onSubmit={handleSaveName}
          />
        ) : null}

        <ActionSheetModal
          visible={actionsVisible}
          title={document.title}
          actions={actions}
          onClose={() => setActionsVisible(false)}
        />
      </SafeAreaView>
    </GestureHandlerRootView>
  );
}

function HeaderButton({
  label,
  onPress,
  disabled,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  return (
    <Pressable
      style={[styles.headerButton, disabled && styles.headerButtonDisabled]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
    >
      <Text style={styles.headerButtonLabel}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: "#1E1E1E",
  },
  safe: {
    flex: 1,
    backgroundColor: "#1E1E1E",
  },
  header: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#333",
  },
  titleWrap: {
    flex: 1,
    minWidth: 0,
    marginRight: 8,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  headerTitle: {
    color: "#CCCCCC",
    fontSize: 15,
    fontWeight: "600",
    flexShrink: 1,
  },
  dirtyDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: "#E5C07B",
    marginLeft: 6,
  },
  headerSubtitle: {
    color: "#858585",
    fontSize: 11,
    marginTop: 1,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  headerButton: {
    backgroundColor: "#2D2D30",
    borderRadius: 6,
    paddingHorizontal: 9,
    paddingVertical: 6,
    minWidth: 30,
    alignItems: "center",
    justifyContent: "center",
  },
  headerButtonDisabled: {
    opacity: 0.45,
  },
  headerButtonLabel: {
    color: "#D4D4D4",
    fontSize: 12,
    fontWeight: "600",
  },
  statusBanner: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#333",
  },
  statusInfo: {
    backgroundColor: "#173B5E",
  },
  statusError: {
    backgroundColor: "#5A1D1D",
  },
  statusText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 16,
  },
  statusInfoText: {
    color: "#D6EAF8",
  },
  statusErrorText: {
    color: "#FADBD8",
  },
  statusDismiss: {
    color: "#E0E0E0",
    fontSize: 13,
    marginLeft: 10,
  },
  editorContainer: {
    flex: 1,
  },
  loading: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
});

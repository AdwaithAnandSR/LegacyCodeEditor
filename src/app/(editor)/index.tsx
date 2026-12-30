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
import { StatusBar } from "expo-status-bar";
import { router, useNavigation } from "expo-router";
import type { DrawerNavigationProp } from "expo-router/drawer";
import { KeyboardController } from "react-native-keyboard-controller";
import type { SyntaxLanguage } from "editor-engine";

import { EditorCanvas } from "@/editor";
import { ActionSheetModal, type ActionSheetItem } from "@/workspace/ActionSheetModal";
import { DocumentTabs } from "@/workspace/DocumentTabs";
import { SaveNameModal } from "@/workspace/SaveNameModal";
import {
  documentStore,
  useDocumentStore,
  type EditorDocument,
} from "@/workspace/documentStore";
import {
  exportTextDocument,
  formatFileSize,
  getErrorMessage,
  pickTextDocument,
  saveTextDocumentAs,
  saveTextDocumentToDirectory,
  utf8ByteLength,
  writeTextToUri,
} from "@/workspace/fileService";
import { detectLanguageFromFilename, languageDisplayName } from "@/workspace/languages";
import { WelcomeScreen } from "@/workspace/WelcomeScreen";
import {
  workspaceExplorerStore,
  useWorkspaceExplorerStore,
} from "@/workspace/workspaceExplorerStore";
import { pickWorkspaceFolder } from "@/workspace/workspaceFiles";
import { workspaceSession } from "@/workspace/workspaceSession";

interface StatusMessage {
  kind: "info" | "error";
  message: string;
}

function summarizeTitles(titles: string[]): string {
  const visible = titles.slice(0, 2).map((title) => `"${title}"`).join(", ");
  return titles.length > 2 ? `${visible} +${titles.length - 2} more` : visible;
}

type SaveDestination =
  | { kind: "appDocuments" }
  | { kind: "folder"; uri: string; name: string };

interface SaveModalState {
  documentId: string;
  mode: "save" | "saveAs";
  initialName: string;
  destination: SaveDestination;
}

const APP_DOCUMENTS_DESTINATION: SaveDestination = { kind: "appDocuments" };

const LANGUAGES: SyntaxLanguage[] = ["javascript", "typescript", "json"];

export default function EditorScreen() {
  const navigation = useNavigation<DrawerNavigationProp<Record<string, object | undefined>>>();
  const documents = useDocumentStore((state) => state.documents);
  const activeId = useDocumentStore((state) => state.activeId);
  const createDocument = useDocumentStore((state) => state.createDocument);
  const setActiveDocument = useDocumentStore((state) => state.setActiveDocument);
  const closeDocument = useDocumentStore((state) => state.closeDocument);
  const markDocumentSaved = useDocumentStore((state) => state.markDocumentSaved);
  const setDocumentLanguage = useDocumentStore((state) => state.setDocumentLanguage);

  const workspaceFolders = useWorkspaceExplorerStore((state) => state.folders);

  const [busy, setBusy] = useState(false);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [status, setStatus] = useState<StatusMessage | null>(null);
  const [actionsVisible, setActionsVisible] = useState(false);
  const [languagePickerVisible, setLanguagePickerVisible] = useState(false);
  const [locationPickerVisible, setLocationPickerVisible] = useState(false);
  const [saveModal, setSaveModal] = useState<SaveModalState | null>(null);

  const activeDoc = documents.find((doc) => doc.id === activeId) ?? null;
  const saveModalDoc = saveModal
    ? documents.find((doc) => doc.id === saveModal.documentId) ?? null
    : null;

  useEffect(() => {
    let cancelled = false;

    const initializeWorkspace = async () => {
      let result: Awaited<ReturnType<typeof workspaceSession.restore>> | null = null;
      try {
        if (documentStore.getState().documents.length === 0) {
          result = await workspaceSession.restore();
        }
      } catch (error) {
        console.warn("Failed to initialize workspace session", error);
      }
      if (cancelled) return;
      setWorkspaceReady(true);

      if (!result) return;
      const problems: string[] = [];
      if (result.skippedTitles.length > 0) {
        const count = result.skippedTitles.length;
        problems.push(
          `${count} file${count === 1 ? "" : "s"} could not be restored (${summarizeTitles(result.skippedTitles)}).`,
        );
      }
      if (result.lostChangesTitles.length > 0) {
        problems.push(
          `Unsaved changes could not be recovered for ${summarizeTitles(result.lostChangesTitles)}.`,
        );
      }
      if (problems.length > 0) {
        setStatus({ kind: "error", message: problems.join(" ") });
      }
      if (result.recoveredDirtyTitles.length > 0) {
        Alert.alert(
          "Recovered unsaved changes",
          `Restored unsaved drafts for ${summarizeTitles(result.recoveredDirtyTitles)}. Save each document to keep the changes, or close its tab to discard them.`,
        );
      }
    };

    void initializeWorkspace();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!status || status.kind !== "info") return;
    const timer = setTimeout(() => setStatus(null), 3500);
    return () => clearTimeout(timer);
  }, [status]);

  const handleNewDocument = useCallback(() => {
    if (busy) return;
    void KeyboardController.dismiss();
    setStatus(null);
    createDocument();
  }, [busy, createDocument]);

  const handleSelectDocument = useCallback(
    (id: string) => {
      if (busy || id === activeId) return;
      void KeyboardController.dismiss();
      setStatus(null);
      setActiveDocument(id);
    },
    [busy, activeId, setActiveDocument],
  );

  const handleOpenFolder = useCallback(async () => {
    if (busy) return;
    void KeyboardController.dismiss();
    setStatus(null);
    setBusy(true);
    try {
      const previousCount = workspaceExplorerStore.getState().folders.length;
      await workspaceExplorerStore.getState().chooseFolder();
      const explorer = workspaceExplorerStore.getState();
      if (explorer.folders.length > previousCount) {
        navigation.openDrawer();
      } else if (explorer.error) {
        setStatus({ kind: "error", message: explorer.error });
      } else if (explorer.notice) {
        setStatus({ kind: "info", message: explorer.notice });
      }
    } finally {
      setBusy(false);
    }
  }, [busy, navigation]);

  const handleOpenDrawer = useCallback(() => {
    void KeyboardController.dismiss();
    navigation.openDrawer();
  }, [navigation]);

  const handleOpenAppDocuments = useCallback(() => {
    if (busy) return;
    void KeyboardController.dismiss();
    navigation.openDrawer();
    void workspaceExplorerStore
      .getState()
      .initialize()
      .then(() => {
        const explorer = workspaceExplorerStore.getState();
        const appFolder = explorer.appDocumentsFolder;
        if (appFolder && explorer.collapsedRoots[appFolder.uri]) {
          explorer.toggleRoot(appFolder.uri);
        }
      });
  }, [busy, navigation]);

  const handleOpen = useCallback(async () => {
    if (busy) return;
    void KeyboardController.dismiss();
    setBusy(true);
    try {
      const picked = await pickTextDocument();
      if (!picked) return;
      documentStore.getState().openDocument({
        name: picked.name,
        uri: picked.uri,
        content: picked.content,
        canWrite: picked.canWrite,
      });
      setStatus({
        kind: "info",
        message: picked.canWrite
          ? `Opened ${picked.name} (${formatFileSize(picked.size)})`
          : `Opened ${picked.name} (read-only; Save creates a copy)`,
      });
    } catch (error) {
      setStatus({
        kind: "error",
        message: getErrorMessage(error, "Could not open the file."),
      });
    } finally {
      setBusy(false);
    }
  }, [busy]);

  const handleSave = useCallback(async () => {
    if (busy || !activeDoc) return;
    if (!activeDoc.uri) {
      setSaveModal({
        documentId: activeDoc.id,
        mode: "save",
        initialName: activeDoc.title,
        destination: APP_DOCUMENTS_DESTINATION,
      });
      return;
    }
    if (!activeDoc.canWrite) {
      setStatus({
        kind: "info",
        message: "This file is read-only. Choose a name to save a copy.",
      });
      setSaveModal({
        documentId: activeDoc.id,
        mode: "saveAs",
        initialName: activeDoc.title,
        destination: APP_DOCUMENTS_DESTINATION,
      });
      return;
    }
    const uri = activeDoc.uri;
    setBusy(true);
    try {
      const content = activeDoc.stateManager.getContent();
      await writeTextToUri(uri, content);
      markDocumentSaved(activeDoc.id);
      setStatus({
        kind: "info",
        message: `Saved ${activeDoc.title} (${formatFileSize(utf8ByteLength(content))})`,
      });
    } catch (error) {
      const message = getErrorMessage(error, "Could not save the file.");
      if (uri.startsWith("content://")) {
        Alert.alert(
          "Couldn't overwrite file",
          `${message}\n\nSave a copy in the app's documents folder instead?`,
          [
            {
              text: "Cancel",
              style: "cancel",
              onPress: () => setStatus({ kind: "error", message }),
            },
            {
              text: "Save a Copy",
              onPress: () => {
                setStatus({
                  kind: "info",
                  message: "Choose a name for the copy.",
                });
                setSaveModal({
                  documentId: activeDoc.id,
                  mode: "saveAs",
                  initialName: activeDoc.title,
                  destination: APP_DOCUMENTS_DESTINATION,
                });
              },
            },
          ],
        );
      } else {
        setStatus({ kind: "error", message });
      }
    } finally {
      setBusy(false);
    }
  }, [busy, activeDoc, markDocumentSaved]);

  const handleSaveName = useCallback(
    async (name: string) => {
      if (busy || !saveModal || !saveModalDoc) return;
      const document = saveModalDoc;
      const destination = saveModal.destination;
      setBusy(true);
      try {
        const content = document.stateManager.getContent();
        const saved =
          destination.kind === "appDocuments"
            ? await saveTextDocumentAs(name, content, document.language)
            : await saveTextDocumentToDirectory(
                destination.uri,
                name,
                content,
                document.language,
              );
        const language = detectLanguageFromFilename(saved.name);
        markDocumentSaved(document.id, {
          title: saved.name,
          uri: saved.uri,
          language,
          canWrite: true,
        });
        setSaveModal(null);
        setLocationPickerVisible(false);
        void workspaceExplorerStore.getState().refresh();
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
    [busy, saveModal, saveModalDoc, markDocumentSaved],
  );

  const handleExport = useCallback(async () => {
    if (busy || !activeDoc) return;
    void KeyboardController.dismiss();
    setBusy(true);
    try {
      const content = activeDoc.stateManager.getContent();
      await exportTextDocument(activeDoc.title, content, activeDoc.language);
      setStatus({ kind: "info", message: `Exported ${activeDoc.title}` });
    } catch (error) {
      setStatus({
        kind: "error",
        message: getErrorMessage(error, "Could not share the file."),
      });
    } finally {
      setBusy(false);
    }
  }, [busy, activeDoc]);

  const handleCloseDocument = useCallback(
    (id: string) => {
      const doc = documentStore.getState().documents.find((candidate) => candidate.id === id);
      if (!doc) return;
      const performClose = () => {
        if (documentStore.getState().activeId === id) {
          void KeyboardController.dismiss();
          setStatus(null);
        }
        closeDocument(id);
      };
      if (doc.isDirty) {
        Alert.alert(
          "Unsaved changes",
          `Discard changes to "${doc.title}"?`,
          [
            { text: "Cancel", style: "cancel" },
            { text: "Discard", style: "destructive", onPress: performClose },
          ],
        );
        return;
      }
      performClose();
    },
    [closeDocument],
  );

  const handleSetLanguage = useCallback(
    (language: SyntaxLanguage) => {
      if (!activeDoc) return;
      setDocumentLanguage(activeDoc.id, language);
      setStatus({
        kind: "info",
        message: `Language set to ${languageDisplayName(language)}`,
      });
    },
    [activeDoc, setDocumentLanguage],
  );

  const openSaveAsModal = useCallback((doc: EditorDocument) => {
    setSaveModal({
      documentId: doc.id,
      mode: "saveAs",
      initialName: doc.title,
      destination: APP_DOCUMENTS_DESTINATION,
    });
  }, []);

  const handleChooseSaveFolder = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const picked = await pickWorkspaceFolder();
      if (picked) {
        setSaveModal((current) =>
          current
            ? {
                ...current,
                destination: {
                  kind: "folder",
                  uri: picked.uri,
                  name: picked.name,
                },
              }
            : current,
        );
      }
    } catch (error) {
      Alert.alert(
        "Couldn't choose folder",
        getErrorMessage(error, "Could not open the folder picker."),
      );
    } finally {
      setBusy(false);
    }
  }, [busy]);

  const setSaveDestination = useCallback((destination: SaveDestination) => {
    setSaveModal((current) =>
      current ? { ...current, destination } : current,
    );
  }, []);

  const locationActions: ActionSheetItem[] = [
    {
      label: `App Documents${
        saveModal?.destination.kind === "appDocuments" ? "  ✓" : ""
      }`,
      onPress: () => {
        setLocationPickerVisible(false);
        setSaveDestination(APP_DOCUMENTS_DESTINATION);
      },
    },
    ...workspaceFolders.map((folder) => ({
      label: `Folder: ${folder.name}${
        saveModal?.destination.kind === "folder" &&
        saveModal.destination.uri === folder.uri
          ? "  ✓"
          : ""
      }`,
      onPress: () => {
        setLocationPickerVisible(false);
        setSaveDestination({
          kind: "folder",
          uri: folder.uri,
          name: folder.name,
        });
      },
    })),
    {
      label: "Choose Folder…",
      onPress: () => {
        setLocationPickerVisible(false);
        void handleChooseSaveFolder();
      },
    },
  ];

  const actions: ActionSheetItem[] = [
    {
      label: "New File",
      onPress: () => {
        setActionsVisible(false);
        handleNewDocument();
      },
    },
    {
      label: "Open Folder…",
      onPress: () => {
        setActionsVisible(false);
        void handleOpenFolder();
      },
    },
    {
      label: "Save As…",
      onPress: () => {
        setActionsVisible(false);
        if (activeDoc) openSaveAsModal(activeDoc);
      },
    },
    {
      label: "Export / Share…",
      onPress: () => {
        setActionsVisible(false);
        void handleExport();
      },
    },
    {
      label: `Language: ${activeDoc ? languageDisplayName(activeDoc.language) : "—"}`,
      onPress: () => {
        setActionsVisible(false);
        setLanguagePickerVisible(true);
      },
    },
    {
      label: "Settings…",
      onPress: () => {
        setActionsVisible(false);
        void KeyboardController.dismiss();
        router.push("/settings");
      },
    },
  ];

  const languageActions: ActionSheetItem[] = LANGUAGES.map((language) => ({
    label: `${languageDisplayName(language)}${activeDoc?.language === language ? "  ✓" : ""}`,
    onPress: () => {
      setLanguagePickerVisible(false);
      handleSetLanguage(language);
    },
  }));

  const documentState = activeDoc
    ? activeDoc.isDirty
      ? "Unsaved changes"
      : activeDoc.uri
        ? "Saved"
        : "Not saved yet"
    : "";
  const subtitle = activeDoc
    ? `${languageDisplayName(activeDoc.language)} · ${
        activeDoc.canWrite ? documentState : `Read-only · ${documentState}`
      }`
    : workspaceReady
      ? "No file open"
      : "Restoring workspace…";

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <StatusBar style="light" />

      <View style={styles.header}>
        <View style={styles.menuButton}>
          <HeaderButton
            label="☰"
            accessibilityLabel="Open file explorer"
            onPress={handleOpenDrawer}
          />
        </View>
        <View style={styles.titleWrap}>
          <View style={styles.titleRow}>
            <Text style={styles.headerTitle} numberOfLines={1}>
              {activeDoc ? activeDoc.title : "LegacyCodeEditor"}
            </Text>
            {activeDoc?.isDirty ? <View style={styles.dirtyDot} /> : null}
          </View>
          <Text style={styles.headerSubtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        </View>
        <View style={styles.headerActions}>
          {busy ? <ActivityIndicator size="small" color="#CCCCCC" /> : null}
          <HeaderButton label="Open" onPress={() => void handleOpen()} disabled={busy} />
          <HeaderButton label="Save" onPress={() => void handleSave()} disabled={busy || !activeDoc} />
          <HeaderButton
            label="⋯"
            accessibilityLabel="More file actions"
            onPress={() => setActionsVisible(true)}
            disabled={busy || !activeDoc}
          />
        </View>
      </View>

        {documents.length > 0 ? (
          <DocumentTabs
            documents={documents}
            activeId={activeId}
            onSelect={handleSelectDocument}
            onClose={handleCloseDocument}
            onNew={handleNewDocument}
          />
        ) : null}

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

        {!workspaceReady ? (
          <View style={styles.loading}>
            <ActivityIndicator color="#CCCCCC" />
          </View>
        ) : activeDoc ? (
          <View style={styles.editorContainer}>
            <EditorCanvas key={activeDoc.id} stateManager={activeDoc.stateManager} />
          </View>
        ) : (
          <WelcomeScreen
            busy={busy}
            onNewFile={handleNewDocument}
            onOpenFile={() => void handleOpen()}
            onOpenFolder={() => void handleOpenFolder()}
            onOpenAppDocuments={handleOpenAppDocuments}
          />
        )}

        {saveModal && saveModalDoc ? (
          <SaveNameModal
            key={`${saveModal.documentId}:${saveModal.mode}:${saveModal.initialName}`}
            visible
            title={saveModal.mode === "saveAs" ? "Save As" : "Save File"}
            initialName={saveModal.initialName}
            confirmLabel={saveModal.mode === "saveAs" ? "Save As" : "Save"}
            submitting={busy}
            destination={
              saveModal.destination.kind === "appDocuments"
                ? "App Documents"
                : saveModal.destination.name
            }
            onChangeDestination={() => {
              if (!busy) setLocationPickerVisible(true);
            }}
            hint={
              saveModal.destination.kind === "appDocuments"
                ? "Saved inside the app's documents folder. Choose Change to pick another folder."
                : `Saved inside "${saveModal.destination.name}" on this device.`
            }
            onCancel={() => {
              if (!busy) {
                setSaveModal(null);
                setLocationPickerVisible(false);
              }
            }}
            onSubmit={(name) => void handleSaveName(name)}
          />
        ) : null}

        <ActionSheetModal
          visible={actionsVisible}
          title={activeDoc?.title}
          actions={actions}
          onClose={() => setActionsVisible(false)}
        />

        <ActionSheetModal
          visible={languagePickerVisible}
          title="Syntax Language"
          actions={languageActions}
          onClose={() => setLanguagePickerVisible(false)}
        />

        <ActionSheetModal
          visible={locationPickerVisible && saveModal !== null}
          title="Save Location"
          actions={locationActions}
          onClose={() => setLocationPickerVisible(false)}
        />
    </SafeAreaView>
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
  menuButton: {
    marginRight: 10,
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

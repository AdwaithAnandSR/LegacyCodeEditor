import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ListRenderItemInfo,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  useDrawerStatus,
  type DrawerContentComponentProps,
} from "expo-router/drawer";
import { KeyboardController } from "react-native-keyboard-controller";
import Animated, {
  cancelAnimation,
  Easing,
  FadeInDown,
  FadeOutUp,
  ReduceMotion,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";

import { useEditorPreferences } from "../store/useEditorPreferences";
import { ActionSheetModal, type ActionSheetItem } from "./ActionSheetModal";
import { SaveNameModal } from "./SaveNameModal";
import {
  documentStore,
  useDocumentStore,
  type EditorDocument,
} from "./documentStore";
import { getDocumentUriAccess, resolveDocumentCanWrite } from "./documentAccess";
import { getErrorMessage, readTextDocumentContent } from "./fileService";
import { workspaceExplorerStore, useWorkspaceExplorerStore } from "./workspaceExplorerStore";
import {
  isWorkspaceUriWithin,
  type WorkspaceEntry,
  type WorkspaceFolder,
} from "./workspaceFiles";
import { flattenWorkspaceTree, type WorkspaceTreeRow } from "./workspaceTree";

const ROW_BASE_PADDING = 8;
const TREE_INDENT = 14;
const LONG_PRESS_DELAY = 400;
const NOTICE_ENTER_DURATION = 220;
const NOTICE_EXIT_DURATION = 180;
const LOADING_PULSE_DURATION = 520;

type ExplorerMenuTarget =
  | { kind: "root"; folder: WorkspaceFolder }
  | { kind: "entry"; entry: WorkspaceEntry };

interface CreateEntryTarget {
  kind: "file" | "folder";
  directoryUri: string;
  directoryName: string;
}

function fileBadge(name: string): { label: string; color: string } {
  const lower = name.toLowerCase();
  if (/\.(tsx?|mts|cts)$/.test(lower)) return { label: "TS", color: "#4FA3E8" };
  if (/\.(jsx?|mjs|cjs)$/.test(lower)) return { label: "JS", color: "#E5C07B" };
  if (/\.jsonc?$/.test(lower)) return { label: "{}", color: "#E0A45C" };
  if (/\.(md|markdown)$/.test(lower)) return { label: "MD", color: "#9DA5B4" };
  return { label: "·", color: "#8A8A8A" };
}

function NoticeBanner({
  message,
  onDismiss,
  animationsEnabled,
}: {
  message: string;
  onDismiss: () => void;
  animationsEnabled: boolean;
}) {
  return (
    <Animated.View
      entering={
        animationsEnabled
          ? FadeInDown.duration(NOTICE_ENTER_DURATION).reduceMotion(
              ReduceMotion.System,
            )
          : undefined
      }
      exiting={
        animationsEnabled
          ? FadeOutUp.duration(NOTICE_EXIT_DURATION).reduceMotion(
              ReduceMotion.System,
            )
          : undefined
      }
      style={styles.noticeBanner}
    >
      <Text style={styles.noticeBannerText}>{message}</Text>
      <Pressable
        onPress={onDismiss}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Dismiss message"
      >
        <Text style={styles.bannerDismiss}>✕</Text>
      </Pressable>
    </Animated.View>
  );
}

function FolderLoadingRow({ paddingLeft }: { paddingLeft: number }) {
  const reducedMotion = useReducedMotion();
  const pulse = useSharedValue(reducedMotion ? 0.7 : 0.3);

  useEffect(() => {
    if (reducedMotion) {
      pulse.value = 0.7;
      return;
    }
    pulse.value = withRepeat(
      withSequence(
        withTiming(0.95, {
          duration: LOADING_PULSE_DURATION,
          easing: Easing.inOut(Easing.ease),
        }),
        withTiming(0.3, {
          duration: LOADING_PULSE_DURATION,
          easing: Easing.inOut(Easing.ease),
        }),
      ),
      -1,
    );
    return () => cancelAnimation(pulse);
  }, [pulse, reducedMotion]);

  const pulseStyle = useAnimatedStyle(() => ({
    opacity: pulse.value,
  }));

  return (
    <View
      style={[styles.row, styles.loadingRow, { paddingLeft }]}
      accessibilityRole="progressbar"
      accessibilityLabel="Loading folder contents"
    >
      <View style={styles.chevronSlot} />
      <Animated.View style={[styles.loadingSkeleton, pulseStyle]} />
    </View>
  );
}

export function WorkspaceExplorer({ navigation }: DrawerContentComponentProps) {
  const drawerStatus = useDrawerStatus();
  const folders = useWorkspaceExplorerStore((state) => state.folders);
  const appDocumentsFolder = useWorkspaceExplorerStore(
    (state) => state.appDocumentsFolder,
  );
  const entriesByDir = useWorkspaceExplorerStore((state) => state.entriesByDir);
  const expandedDirs = useWorkspaceExplorerStore((state) => state.expandedDirs);
  const collapsedRoots = useWorkspaceExplorerStore((state) => state.collapsedRoots);
  const loadingDirs = useWorkspaceExplorerStore((state) => state.loadingDirs);
  const errorByDir = useWorkspaceExplorerStore((state) => state.errorByDir);
  const initialized = useWorkspaceExplorerStore((state) => state.initialized);
  const initializing = useWorkspaceExplorerStore((state) => state.initializing);
  const busy = useWorkspaceExplorerStore((state) => state.busy);
  const busyTask = useWorkspaceExplorerStore((state) => state.busyTask);
  const refreshing = useWorkspaceExplorerStore((state) => state.refreshing);
  const storeError = useWorkspaceExplorerStore((state) => state.error);
  const notice = useWorkspaceExplorerStore((state) => state.notice);
  const clipboard = useWorkspaceExplorerStore((state) => state.clipboard);

  const noticeAnimationsEnabled = useEditorPreferences(
    (state) => state.noticeAnimationsEnabled,
  );
  const noticeAutoDismissEnabled = useEditorPreferences(
    (state) => state.noticeAutoDismissEnabled,
  );
  const noticeAutoDismissSeconds = useEditorPreferences(
    (state) => state.noticeAutoDismissSeconds,
  );

  const documents = useDocumentStore((state) => state.documents);
  const activeId = useDocumentStore((state) => state.activeId);

  const [openingUri, setOpeningUri] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [menuTarget, setMenuTarget] = useState<ExplorerMenuTarget | null>(null);
  const [renameTarget, setRenameTarget] = useState<ExplorerMenuTarget | null>(null);
  const [createTarget, setCreateTarget] = useState<CreateEntryTarget | null>(null);

  useEffect(() => {
    void workspaceExplorerStore.getState().initialize();
  }, []);

  useEffect(() => {
    if (drawerStatus === "open") {
      void KeyboardController.dismiss();
    }
  }, [drawerStatus]);

  useEffect(() => {
    if (!notice || !noticeAutoDismissEnabled) return;
    const timer = setTimeout(() => {
      workspaceExplorerStore.getState().clearNotice();
    }, noticeAutoDismissSeconds * 1000);
    return () => clearTimeout(timer);
  }, [notice, noticeAutoDismissEnabled, noticeAutoDismissSeconds]);

  const docsByUri = useMemo(() => {
    const map = new Map<string, EditorDocument>();
    for (const doc of documents) {
      if (doc.uri) map.set(doc.uri, doc);
    }
    return map;
  }, [documents]);

  const rootFolders = useMemo(
    () =>
      appDocumentsFolder
        ? [
            appDocumentsFolder,
            ...folders.filter((folder) => folder.uri !== appDocumentsFolder.uri),
          ]
        : folders,
    [appDocumentsFolder, folders],
  );

  const rows = useMemo(
    () =>
      flattenWorkspaceTree({
        folders: rootFolders,
        entriesByDir,
        expandedDirs,
        collapsedRoots,
        loadingDirs,
        errorByDir,
      }),
    [
      entriesByDir,
      errorByDir,
      collapsedRoots,
      expandedDirs,
      rootFolders,
      loadingDirs,
    ],
  );

  const handleChooseFolder = useCallback(() => {
    setOpenError(null);
    void workspaceExplorerStore.getState().chooseFolder();
  }, []);

  const handleRefresh = useCallback(() => {
    setOpenError(null);
    void workspaceExplorerStore.getState().refresh();
  }, []);

  const handleRemoveFolder = useCallback((uri: string) => {
    setOpenError(null);
    workspaceExplorerStore.getState().removeFolder(uri);
  }, []);

  const handleToggleRoot = useCallback((uri: string) => {
    workspaceExplorerStore.getState().toggleRoot(uri);
  }, []);

  const handleToggleDirectory = useCallback((uri: string) => {
    void workspaceExplorerStore.getState().toggleDirectory(uri);
  }, []);

  const handleRetryDirectory = useCallback((uri: string) => {
    void workspaceExplorerStore.getState().reloadDirectory(uri);
  }, []);

  const handleOpenFile = useCallback(
    async (entry: WorkspaceEntry) => {
      if (openingUri) return;
      setOpenError(null);

      const existing = documentStore
        .getState()
        .documents.find((doc) => doc.uri === entry.uri);
      if (existing) {
        documentStore.getState().setActiveDocument(existing.id);
        navigation.closeDrawer();
        return;
      }

      setOpeningUri(entry.uri);
      try {
        const { content } = await readTextDocumentContent(entry.uri, entry.name);
        const access = getDocumentUriAccess(entry.uri);
        documentStore.getState().openDocument({
          name: entry.name,
          uri: entry.uri,
          content,
          canWrite: resolveDocumentCanWrite(entry.uri, access),
        });
        navigation.closeDrawer();
      } catch (error) {
        setOpenError(getErrorMessage(error, `Could not open "${entry.name}".`));
      } finally {
        setOpeningUri(null);
      }
    },
    [navigation, openingUri],
  );

  const dismissError = useCallback(() => {
    setOpenError(null);
    workspaceExplorerStore.getState().clearError();
  }, []);

  const dismissNotice = useCallback(() => {
    workspaceExplorerStore.getState().clearNotice();
  }, []);

  const closeMenu = useCallback(() => {
    setMenuTarget(null);
  }, []);

  const openFolderMenu = useCallback((folder: WorkspaceFolder) => {
    setMenuTarget({ kind: "root", folder });
  }, []);

  const openEntryMenu = useCallback((entry: WorkspaceEntry) => {
    setMenuTarget({ kind: "entry", entry });
  }, []);

  const canPasteInto = useCallback(
    (targetUri: string) => {
      if (!clipboard) return false;
      if (!clipboard.isDirectory) return true;
      return !isWorkspaceUriWithin(targetUri, clipboard.uri);
    },
    [clipboard],
  );

  const handleRenameRequest = useCallback((target: ExplorerMenuTarget) => {
    setMenuTarget(null);
    setRenameTarget(target);
  }, []);

  const handleCreateRequest = useCallback((target: CreateEntryTarget) => {
    setMenuTarget(null);
    setCreateTarget(target);
  }, []);

  const handleCreateSubmit = useCallback(
    (name: string) => {
      const target = createTarget;
      setCreateTarget(null);
      if (!target) return;
      const explorer = workspaceExplorerStore.getState();
      if (target.kind === "file") {
        void explorer.createFile(target.directoryUri, name);
      } else {
        void explorer.createFolder(target.directoryUri, name);
      }
    },
    [createTarget],
  );

  const handleRenameSubmit = useCallback(
    (name: string) => {
      const target = renameTarget;
      setRenameTarget(null);
      if (!target) return;
      if (target.kind === "root") {
        workspaceExplorerStore.getState().renameFolder(target.folder.uri, name);
      } else {
        void workspaceExplorerStore.getState().renameEntry(target.entry, name);
      }
    },
    [renameTarget],
  );

  const handleDeleteRequest = useCallback((entry: WorkspaceEntry) => {
    setMenuTarget(null);
    Alert.alert(
      entry.isDirectory ? "Delete folder?" : "Delete file?",
      entry.isDirectory
        ? `Delete "${entry.name}" and everything inside it? This cannot be undone.`
        : `Delete "${entry.name}"? This cannot be undone.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            void workspaceExplorerStore.getState().deleteEntry(entry);
          },
        },
      ],
    );
  }, []);

  const renderTreeRow = useCallback(
    ({ item }: ListRenderItemInfo<WorkspaceTreeRow>) => {
      const paddingLeft = ROW_BASE_PADDING + item.depth * TREE_INDENT;

      if (item.kind === "root") {
        const expanded = collapsedRoots[item.folder.uri] !== true;
        const isAppRoot = appDocumentsFolder?.uri === item.folder.uri;
        return (
          <Pressable
            style={({ pressed }) => [
              styles.row,
              styles.rootRow,
              { paddingLeft },
              pressed && styles.rowPressed,
            ]}
            onPress={() => handleToggleRoot(item.folder.uri)}
            onLongPress={() => openFolderMenu(item.folder)}
            delayLongPress={LONG_PRESS_DELAY}
            disabled={busy}
            accessibilityRole="button"
            accessibilityState={{ expanded, disabled: busy }}
            accessibilityHint="Long press for folder options"
            accessibilityLabel={`${isAppRoot ? "App Documents folder" : "Folder"} ${
              item.folder.name
            }, ${expanded ? "expanded" : "collapsed"}`}
          >
            <Text style={styles.rootChevron}>{expanded ? "▾" : "▸"}</Text>
            <Text
              style={[styles.rootName, isAppRoot && styles.appRootName]}
              numberOfLines={1}
              ellipsizeMode="middle"
            >
              {item.folder.name}
            </Text>
            {isAppRoot ? <Text style={styles.appRootBadge}>LOCAL</Text> : null}
          </Pressable>
        );
      }

      if (item.kind === "loading") {
        return <FolderLoadingRow paddingLeft={paddingLeft} />;
      }

      if (item.kind === "empty") {
        return (
          <View style={[styles.row, { paddingLeft }]}>
            <Text style={styles.emptyFolderText}>Empty folder</Text>
          </View>
        );
      }

      if (item.kind === "error") {
        return (
          <Pressable
            style={({ pressed }) => [
              styles.row,
              { paddingLeft },
              pressed && styles.rowPressed,
            ]}
            onPress={() => handleRetryDirectory(item.uri)}
            disabled={busy}
            accessibilityRole="button"
            accessibilityState={{ disabled: busy }}
            accessibilityLabel={`${item.message} Tap to retry`}
          >
            <Text style={styles.treeErrorText} numberOfLines={2}>
              {`${item.message} Tap to retry.`}
            </Text>
          </Pressable>
        );
      }

      const { entry, depth } = item;

      if (entry.isDirectory) {
        const expanded = expandedDirs[entry.uri] === true;
        const loading = loadingDirs[entry.uri] === true;
        return (
          <Pressable
            style={({ pressed }) => [
              styles.row,
              { paddingLeft: ROW_BASE_PADDING + depth * TREE_INDENT },
              pressed && styles.rowPressed,
            ]}
            onPress={() => handleToggleDirectory(entry.uri)}
            onLongPress={() => openEntryMenu(entry)}
            delayLongPress={LONG_PRESS_DELAY}
            disabled={busy}
            accessibilityRole="button"
            accessibilityState={{ expanded, disabled: busy }}
            accessibilityHint="Long press for folder options"
            accessibilityLabel={`Folder ${entry.name}, ${expanded ? "expanded" : "collapsed"}`}
          >
            <View style={styles.chevronSlot}>
              {loading ? (
                <ActivityIndicator size="small" color="#9A9A9A" />
              ) : (
                <Text style={styles.chevron}>{expanded ? "▾" : "▸"}</Text>
              )}
            </View>
            <Text style={styles.treeFolderName} numberOfLines={1} ellipsizeMode="middle">
              {entry.name}
            </Text>
          </Pressable>
        );
      }

      const doc = docsByUri.get(entry.uri);
      const active = doc !== undefined && doc.id === activeId;
      const opening = openingUri === entry.uri;
      const badge = fileBadge(entry.name);

      return (
        <Pressable
          style={({ pressed }) => [
            styles.row,
            { paddingLeft: ROW_BASE_PADDING + depth * TREE_INDENT },
            active && styles.rowActive,
            pressed && styles.rowPressed,
          ]}
          onPress={() => void handleOpenFile(entry)}
          onLongPress={() => openEntryMenu(entry)}
          delayLongPress={LONG_PRESS_DELAY}
          disabled={openingUri !== null || busy}
          accessibilityRole="button"
          accessibilityState={{ selected: active, disabled: openingUri !== null || busy }}
          accessibilityHint="Long press for file options"
          accessibilityLabel={`${entry.name}${doc ? ", open" : ""}${
            doc?.isDirty ? ", unsaved changes" : ""
          }`}
        >
          <View style={styles.chevronSlot} />
          <Text style={[styles.fileBadge, { color: badge.color }]}>{badge.label}</Text>
          <Text
            style={[
              styles.fileName,
              doc !== undefined && !active && styles.openFileName,
              active && styles.activeFileName,
            ]}
            numberOfLines={1}
            ellipsizeMode="middle"
          >
            {entry.name}
          </Text>
          {opening ? (
            <ActivityIndicator size="small" color="#CCCCCC" />
          ) : doc?.isDirty ? (
            <View style={styles.dirtyDot} />
          ) : null}
        </Pressable>
      );
    },
    [
      activeId,
      appDocumentsFolder,
      busy,
      collapsedRoots,
      docsByUri,
      expandedDirs,
      handleOpenFile,
      handleRetryDirectory,
      handleToggleDirectory,
      handleToggleRoot,
      loadingDirs,
      openEntryMenu,
      openFolderMenu,
      openingUri,
    ],
  );

  const initializingFolder = !initialized || initializing;
  const choosingFolder = busy && busyTask?.kind === "choose-folder";
  const busyMessage = busy ? (busyTask?.message ?? "Working…") : null;
  const showBusyBanner = busyMessage !== null && !choosingFolder;
  const bannerMessage = openError ?? storeError;

  const menuActions: ActionSheetItem[] = [];
  if (menuTarget?.kind === "root") {
    const folder = menuTarget.folder;
    const isAppRoot = appDocumentsFolder?.uri === folder.uri;
    if (!isAppRoot) {
      menuActions.push(
        {
          label: "Close Folder",
          destructive: true,
          onPress: () => {
            closeMenu();
            handleRemoveFolder(folder.uri);
          },
        },
        {
          label: "Rename",
          onPress: () => handleRenameRequest({ kind: "root", folder }),
        },
      );
    }
    menuActions.push(
      {
        label: "New File…",
        onPress: () =>
          handleCreateRequest({
            kind: "file",
            directoryUri: folder.uri,
            directoryName: folder.name,
          }),
      },
      {
        label: "New Folder…",
        onPress: () =>
          handleCreateRequest({
            kind: "folder",
            directoryUri: folder.uri,
            directoryName: folder.name,
          }),
      },
      {
        label: "Insert from Files…",
        onPress: () => {
          closeMenu();
          void workspaceExplorerStore.getState().insertFiles(folder.uri);
        },
      },
    );
    if (!isAppRoot) {
      menuActions.push(
        {
          label: "Copy Folder",
          onPress: () => {
            closeMenu();
            workspaceExplorerStore.getState().copyFolder(folder);
          },
        },
        {
          label: "Cut Folder",
          onPress: () => {
            closeMenu();
            workspaceExplorerStore.getState().cutFolder(folder);
          },
        },
      );
    }
    if (canPasteInto(folder.uri)) {
      menuActions.push({
        label: "Paste Here",
        onPress: () => {
          closeMenu();
          void workspaceExplorerStore.getState().pasteEntry(folder.uri);
        },
      });
    }
  } else if (menuTarget?.kind === "entry") {
    const entry = menuTarget.entry;
    if (!entry.isDirectory) {
      menuActions.push({
        label: "Open",
        onPress: () => {
          closeMenu();
          void handleOpenFile(entry);
        },
      });
    }
    menuActions.push({
      label: "Rename",
      onPress: () => handleRenameRequest({ kind: "entry", entry }),
    });
    if (entry.isDirectory) {
      menuActions.push(
        {
          label: "New File…",
          onPress: () =>
            handleCreateRequest({
              kind: "file",
              directoryUri: entry.uri,
              directoryName: entry.name,
            }),
        },
        {
          label: "New Folder…",
          onPress: () =>
            handleCreateRequest({
              kind: "folder",
              directoryUri: entry.uri,
              directoryName: entry.name,
            }),
        },
        {
          label: "Insert from Files…",
          onPress: () => {
            closeMenu();
            void workspaceExplorerStore.getState().insertFiles(entry.uri);
          },
        },
      );
    }
    menuActions.push(
      {
        label: entry.isDirectory ? "Copy Folder" : "Copy File",
        onPress: () => {
          closeMenu();
          workspaceExplorerStore.getState().copyEntry(entry);
        },
      },
      {
        label: entry.isDirectory ? "Cut Folder" : "Cut File",
        onPress: () => {
          closeMenu();
          workspaceExplorerStore.getState().cutEntry(entry);
        },
      },
    );
    if (entry.isDirectory && canPasteInto(entry.uri)) {
      menuActions.push({
        label: "Paste Here",
        onPress: () => {
          closeMenu();
          void workspaceExplorerStore.getState().pasteEntry(entry.uri);
        },
      });
    }
    menuActions.push({
      label: entry.isDirectory ? "Delete Folder" : "Delete File",
      destructive: true,
      onPress: () => handleDeleteRequest(entry),
    });
  }

  const menuTitle = menuTarget
    ? menuTarget.kind === "root"
      ? menuTarget.folder.name
      : menuTarget.entry.name
    : undefined;

  return (
    <SafeAreaView style={styles.container} edges={["top", "bottom"]}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Explorer</Text>
        <View style={styles.headerActions}>
          {rootFolders.length > 0 ? (
            <Pressable
              style={[
                styles.headerAction,
                (refreshing || busy) && styles.disabled,
              ]}
              onPress={handleRefresh}
              disabled={refreshing || busy}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Refresh folders"
            >
              {refreshing ? (
                <ActivityIndicator size="small" color="#D4D4D4" />
              ) : (
                <Text style={styles.headerActionLabel}>Refresh</Text>
              )}
            </Pressable>
          ) : null}
          <Pressable
            style={styles.closeDrawerButton}
            onPress={() => navigation.closeDrawer()}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Close file explorer"
          >
            <Text style={styles.closeDrawerLabel}>✕</Text>
          </Pressable>
        </View>
      </View>

      {rootFolders.length === 0 ? (
        <View style={styles.emptyState}>
          {initializingFolder ? (
            <ActivityIndicator color="#CCCCCC" />
          ) : (
            <>
              <View style={styles.emptyBadge}>
                <Text style={styles.emptyBadgeText}>{"</>"}</Text>
              </View>
              <Text style={styles.emptyTitle}>Open a folder</Text>
              <Text style={styles.emptyDescription}>
                Browse one or more project folders and switch between their files without
                leaving the editor.
              </Text>
              <Pressable
                style={[styles.primaryButton, busy && styles.disabled]}
                onPress={handleChooseFolder}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel="Open folder"
              >
                {busy ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.primaryButtonLabel}>Open Folder</Text>
                )}
              </Pressable>
              {notice ? (
                <NoticeBanner
                  message={notice}
                  onDismiss={dismissNotice}
                  animationsEnabled={noticeAnimationsEnabled}
                />
              ) : null}
              {storeError ? (
                <View style={styles.banner}>
                  <Text style={styles.bannerText}>{storeError}</Text>
                  <Pressable
                    onPress={dismissError}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel="Dismiss message"
                  >
                    <Text style={styles.bannerDismiss}>✕</Text>
                  </Pressable>
                </View>
              ) : null}
            </>
          )}
        </View>
      ) : (
        <>
          <View style={styles.folderBar}>
            <View style={styles.folderTitleWrap}>
              <Text style={styles.folderLabel}>
                {folders.length === 0
                  ? "App Documents"
                  : folders.length === 1
                    ? "Workspace"
                    : `Workspace · ${folders.length} folders`}
              </Text>
              <Text
                style={styles.folderName}
                numberOfLines={1}
                ellipsizeMode="middle"
              >
                {rootFolders.map((item) => item.name).join(", ")}
              </Text>
            </View>
            <Pressable
              style={[
                styles.folderAction,
                (busy || refreshing) && styles.disabled,
              ]}
              onPress={handleChooseFolder}
              disabled={busy || refreshing}
              accessibilityRole="button"
              accessibilityLabel="Add folder"
            >
              {choosingFolder ? (
                <ActivityIndicator size="small" color="#D4D4D4" />
              ) : (
                <Text style={styles.folderActionLabel}>Add Folder</Text>
              )}
            </Pressable>
          </View>

          {showBusyBanner && busyMessage ? (
            <View
              style={styles.busyBanner}
              accessibilityRole="progressbar"
              accessibilityLabel={busyMessage}
              accessibilityLiveRegion="polite"
            >
              <ActivityIndicator size="small" color="#4FA3E8" />
              <Text style={styles.busyBannerText} numberOfLines={2}>
                {busyMessage}
              </Text>
            </View>
          ) : null}

          {notice ? (
            <NoticeBanner
              message={notice}
              onDismiss={dismissNotice}
              animationsEnabled={noticeAnimationsEnabled}
            />
          ) : null}

          {bannerMessage ? (
            <View style={styles.banner}>
              <Text style={styles.bannerText}>{bannerMessage}</Text>
              <Pressable
                onPress={dismissError}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Dismiss message"
              >
                <Text style={styles.bannerDismiss}>✕</Text>
              </Pressable>
            </View>
          ) : null}

          <FlatList
            data={rows}
            renderItem={renderTreeRow}
            keyExtractor={(row) => row.key}
            contentContainerStyle={styles.listContent}
            ListEmptyComponent={
              <Text style={styles.listEmptyText}>This folder is empty.</Text>
            }
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            showsVerticalScrollIndicator={false}
            initialNumToRender={40}
            maxToRenderPerBatch={40}
            windowSize={9}
          />
        </>
      )}

      <ActionSheetModal
        visible={menuTarget !== null}
        title={menuTitle}
        actions={menuActions}
        onClose={closeMenu}
      />

      {renameTarget ? (
        <SaveNameModal
          key={
            renameTarget.kind === "root"
              ? `root:${renameTarget.folder.uri}`
              : `entry:${renameTarget.entry.uri}`
          }
          visible
          title={
            renameTarget.kind === "root"
              ? "Rename Workspace Folder"
              : renameTarget.entry.isDirectory
                ? "Rename Folder"
                : "Rename File"
          }
          initialName={
            renameTarget.kind === "root"
              ? renameTarget.folder.name
              : renameTarget.entry.name
          }
          confirmLabel="Rename"
          label="New name"
          hint={
            renameTarget.kind === "root"
              ? "This changes the name shown in the workspace."
              : "Enter a new name for this item in the folder."
          }
          submitting={busy}
          onCancel={() => setRenameTarget(null)}
          onSubmit={handleRenameSubmit}
        />
      ) : null}

      {createTarget ? (
        <SaveNameModal
          key={`create:${createTarget.kind}:${createTarget.directoryUri}`}
          visible
          title={createTarget.kind === "file" ? "New File" : "New Folder"}
          initialName={createTarget.kind === "file" ? "untitled.ts" : ""}
          placeholder={createTarget.kind === "file" ? "untitled.ts" : "folder-name"}
          label={createTarget.kind === "file" ? "File name" : "Folder name"}
          confirmLabel="Create"
          hint={
            createTarget.kind === "file"
              ? `Created inside "${createTarget.directoryName}". Include an extension such as .ts, .js, or .json.`
              : `Created inside "${createTarget.directoryName}".`
          }
          submitting={busy}
          onCancel={() => setCreateTarget(null)}
          onSubmit={handleCreateSubmit}
        />
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#252526",
  },
  header: {
    height: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#333",
  },
  headerTitle: {
    color: "#A0A0A0",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.9,
    textTransform: "uppercase",
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  headerAction: {
    minWidth: 62,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#333337",
    borderRadius: 6,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  headerActionLabel: {
    color: "#D4D4D4",
    fontSize: 11,
    fontWeight: "600",
  },
  closeDrawerButton: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 6,
  },
  closeDrawerLabel: {
    color: "#B0B0B0",
    fontSize: 15,
  },
  disabled: {
    opacity: 0.45,
  },
  emptyState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 28,
    paddingBottom: 28,
  },
  emptyBadge: {
    width: 52,
    height: 52,
    borderRadius: 12,
    backgroundColor: "#2D2D30",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#3F3F46",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  emptyBadgeText: {
    color: "#4FA3E8",
    fontSize: 17,
    fontWeight: "700",
  },
  emptyTitle: {
    color: "#E6E6E6",
    fontSize: 17,
    fontWeight: "600",
  },
  emptyDescription: {
    color: "#9A9A9A",
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
    marginTop: 8,
  },
  primaryButton: {
    backgroundColor: "#0E7AD4",
    borderRadius: 8,
    paddingHorizontal: 20,
    paddingVertical: 11,
    minWidth: 144,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 20,
  },
  primaryButtonLabel: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "600",
  },
  noticeBanner: {
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#3A3324",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#3A3A3D",
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  noticeBannerText: {
    flex: 1,
    color: "#E5C07B",
    fontSize: 12,
    lineHeight: 16,
    marginRight: 8,
  },
  folderBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 9,
    backgroundColor: "#2D2D30",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#333",
  },
  folderTitleWrap: {
    flex: 1,
    minWidth: 0,
    marginRight: 2,
  },
  folderLabel: {
    color: "#8C8C8C",
    fontSize: 9,
    fontWeight: "700",
    letterSpacing: 0.7,
    textTransform: "uppercase",
  },
  folderName: {
    color: "#E6E6E6",
    fontSize: 14,
    fontWeight: "600",
    marginTop: 1,
  },
  folderAction: {
    minWidth: 48,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#3A3A3D",
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  folderActionLabel: {
    color: "#D4D4D4",
    fontSize: 11,
    fontWeight: "600",
  },
  busyBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#203247",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#2D4A66",
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  busyBannerText: {
    flex: 1,
    color: "#CFE6FA",
    fontSize: 12,
    fontWeight: "600",
    lineHeight: 16,
  },
  rootRow: {
    backgroundColor: "#2A2D2E",
    minHeight: 32,
    paddingRight: 10,
  },
  rootChevron: {
    width: 16,
    color: "#A0A0A0",
    fontSize: 11,
    marginRight: 2,
  },
  rootName: {
    flex: 1,
    color: "#F0F0F0",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.2,
  },
  appRootName: {
    color: "#D6EAF8",
  },
  appRootBadge: {
    color: "#7FB6E0",
    fontSize: 8,
    fontWeight: "700",
    letterSpacing: 0.7,
    marginLeft: 6,
  },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#5A1D1D",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#3A3A3D",
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  bannerText: {
    flex: 1,
    color: "#FADBD8",
    fontSize: 12,
    lineHeight: 16,
    marginRight: 8,
  },
  bannerDismiss: {
    color: "#F0D0CC",
    fontSize: 13,
  },
  listContent: {
    paddingVertical: 6,
    paddingBottom: 24,
  },
  listEmptyText: {
    color: "#8C8C8C",
    fontSize: 12,
    textAlign: "center",
    paddingVertical: 20,
  },
  row: {
    minHeight: 34,
    flexDirection: "row",
    alignItems: "center",
    paddingRight: 10,
  },
  rowPressed: {
    backgroundColor: "#2A2D2E",
  },
  rowActive: {
    backgroundColor: "#37373D",
  },
  chevronSlot: {
    width: 20,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 2,
  },
  chevron: {
    color: "#A0A0A0",
    fontSize: 11,
  },
  treeFolderName: {
    flex: 1,
    color: "#D4D4D4",
    fontSize: 13,
    fontWeight: "500",
  },
  fileBadge: {
    width: 20,
    textAlign: "center",
    fontSize: 9,
    fontWeight: "800",
    marginRight: 4,
  },
  fileName: {
    flex: 1,
    color: "#C8C8C8",
    fontSize: 13,
  },
  openFileName: {
    color: "#D4D4D4",
  },
  activeFileName: {
    color: "#FFFFFF",
    fontWeight: "600",
  },
  dirtyDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: "#E5C07B",
    marginLeft: 6,
  },
  loadingRow: {
    minHeight: 30,
  },
  loadingSkeleton: {
    width: 112,
    height: 8,
    borderRadius: 4,
    backgroundColor: "#4A4A4E",
  },
  emptyFolderText: {
    color: "#8A8A8A",
    fontSize: 12,
    paddingVertical: 6,
  },
  treeErrorText: {
    flex: 1,
    color: "#F48771",
    fontSize: 12,
    lineHeight: 16,
    paddingVertical: 6,
  },
});

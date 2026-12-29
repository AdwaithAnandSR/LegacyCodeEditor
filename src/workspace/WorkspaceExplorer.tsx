import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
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

import {
  documentStore,
  useDocumentStore,
  type EditorDocument,
} from "./documentStore";
import { getErrorMessage, readTextDocumentContent } from "./fileService";
import { workspaceExplorerStore, useWorkspaceExplorerStore } from "./workspaceExplorerStore";
import type { WorkspaceEntry } from "./workspaceFiles";
import { flattenWorkspaceTree, type WorkspaceTreeRow } from "./workspaceTree";

const ROW_BASE_PADDING = 8;
const TREE_INDENT = 14;

function fileBadge(name: string): { label: string; color: string } {
  const lower = name.toLowerCase();
  if (/\.(tsx?|mts|cts)$/.test(lower)) return { label: "TS", color: "#4FA3E8" };
  if (/\.(jsx?|mjs|cjs)$/.test(lower)) return { label: "JS", color: "#E5C07B" };
  if (/\.jsonc?$/.test(lower)) return { label: "{}", color: "#E0A45C" };
  if (/\.(md|markdown)$/.test(lower)) return { label: "MD", color: "#9DA5B4" };
  return { label: "·", color: "#8A8A8A" };
}

export function WorkspaceExplorer({ navigation }: DrawerContentComponentProps) {
  const drawerStatus = useDrawerStatus();
  const folders = useWorkspaceExplorerStore((state) => state.folders);
  const entriesByDir = useWorkspaceExplorerStore((state) => state.entriesByDir);
  const expandedDirs = useWorkspaceExplorerStore((state) => state.expandedDirs);
  const collapsedRoots = useWorkspaceExplorerStore((state) => state.collapsedRoots);
  const loadingDirs = useWorkspaceExplorerStore((state) => state.loadingDirs);
  const errorByDir = useWorkspaceExplorerStore((state) => state.errorByDir);
  const initialized = useWorkspaceExplorerStore((state) => state.initialized);
  const initializing = useWorkspaceExplorerStore((state) => state.initializing);
  const busy = useWorkspaceExplorerStore((state) => state.busy);
  const refreshing = useWorkspaceExplorerStore((state) => state.refreshing);
  const storeError = useWorkspaceExplorerStore((state) => state.error);
  const notice = useWorkspaceExplorerStore((state) => state.notice);

  const documents = useDocumentStore((state) => state.documents);
  const activeId = useDocumentStore((state) => state.activeId);

  const [openingUri, setOpeningUri] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  useEffect(() => {
    void workspaceExplorerStore.getState().initialize();
  }, []);

  useEffect(() => {
    if (drawerStatus === "open") {
      void KeyboardController.dismiss();
    }
  }, [drawerStatus]);

  const docsByUri = useMemo(() => {
    const map = new Map<string, EditorDocument>();
    for (const doc of documents) {
      if (doc.uri) map.set(doc.uri, doc);
    }
    return map;
  }, [documents]);

  const rows = useMemo(
    () =>
      flattenWorkspaceTree({
        folders,
        entriesByDir,
        expandedDirs,
        collapsedRoots,
        loadingDirs,
        errorByDir,
      }),
    [entriesByDir, errorByDir, collapsedRoots, expandedDirs, folders, loadingDirs],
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
        documentStore.getState().openDocument({
          name: entry.name,
          uri: entry.uri,
          content,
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

  const renderTreeRow = useCallback(
    ({ item }: ListRenderItemInfo<WorkspaceTreeRow>) => {
      const paddingLeft = ROW_BASE_PADDING + item.depth * TREE_INDENT;

      if (item.kind === "root") {
        const expanded = collapsedRoots[item.folder.uri] !== true;
        return (
          <View style={[styles.row, styles.rootRow, { paddingLeft }]}>
            <Pressable
              style={({ pressed }) => [
                styles.rootToggle,
                pressed && styles.rootTogglePressed,
              ]}
              onPress={() => handleToggleRoot(item.folder.uri)}
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              accessibilityLabel={`Folder ${item.folder.name}, ${
                expanded ? "expanded" : "collapsed"
              }`}
            >
              <Text style={styles.rootChevron}>{expanded ? "▾" : "▸"}</Text>
              <Text
                style={styles.rootName}
                numberOfLines={1}
                ellipsizeMode="middle"
              >
                {item.folder.name}
              </Text>
            </Pressable>
            <Pressable
              style={[
                styles.rootRemoveButton,
                (busy || refreshing) && styles.disabled,
              ]}
              onPress={() => handleRemoveFolder(item.folder.uri)}
              disabled={busy || refreshing}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`Close folder ${item.folder.name}`}
            >
              <Text style={styles.rootRemoveLabel}>✕</Text>
            </Pressable>
          </View>
        );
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
            accessibilityRole="button"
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
            accessibilityRole="button"
            accessibilityState={{ expanded }}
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
          disabled={openingUri !== null}
          accessibilityRole="button"
          accessibilityState={{ selected: active }}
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
      busy,
      collapsedRoots,
      docsByUri,
      expandedDirs,
      handleOpenFile,
      handleRemoveFolder,
      handleRetryDirectory,
      handleToggleDirectory,
      handleToggleRoot,
      loadingDirs,
      openingUri,
      refreshing,
    ],
  );

  const initializingFolder = !initialized || initializing;
  const bannerMessage = openError ?? storeError;

  return (
    <SafeAreaView style={styles.container} edges={["top", "bottom"]}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Explorer</Text>
        <View style={styles.headerActions}>
          {folders.length > 0 ? (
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

      {folders.length === 0 ? (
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
                <View style={styles.noticeBanner}>
                  <Text style={styles.noticeBannerText}>{notice}</Text>
                  <Pressable
                    onPress={dismissNotice}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel="Dismiss message"
                  >
                    <Text style={styles.bannerDismiss}>✕</Text>
                  </Pressable>
                </View>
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
                {folders.length === 1 ? "Workspace" : `Workspace · ${folders.length} folders`}
              </Text>
              <Text
                style={styles.folderName}
                numberOfLines={1}
                ellipsizeMode="middle"
              >
                {folders.map((item) => item.name).join(", ")}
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
              {busy ? (
                <ActivityIndicator size="small" color="#D4D4D4" />
              ) : (
                <Text style={styles.folderActionLabel}>Add Folder</Text>
              )}
            </Pressable>
          </View>

          {notice ? (
            <View style={styles.noticeBanner}>
              <Text style={styles.noticeBannerText}>{notice}</Text>
              <Pressable
                onPress={dismissNotice}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Dismiss message"
              >
                <Text style={styles.bannerDismiss}>✕</Text>
              </Pressable>
            </View>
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
  rootRow: {
    backgroundColor: "#2A2D2E",
    minHeight: 32,
    paddingRight: 6,
  },
  rootToggle: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "stretch",
  },
  rootTogglePressed: {
    opacity: 0.7,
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
  rootRemoveButton: {
    width: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 5,
  },
  rootRemoveLabel: {
    color: "#9A9A9A",
    fontSize: 11,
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

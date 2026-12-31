import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import {
  FlashList,
  type FlashListRef,
  type ListRenderItemInfo,
} from "@shopify/flash-list";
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
  makeMutable,
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
  type SharedValue,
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
import {
  flattenWorkspaceTreeForList,
  WORKSPACE_TREE_ROW_HEIGHTS,
  type VirtualizedWorkspaceTreeRow,
} from "./workspaceTree";

const ROW_BASE_PADDING = 8;
const TREE_INDENT = 14;
const LONG_PRESS_DELAY = 400;
const NOTICE_ENTER_DURATION = 220;
const NOTICE_EXIT_DURATION = 180;
const LOADING_PULSE_DURATION = 520;
const TREE_SLIDE_DURATION = 220;
const TREE_SLIDE_EASING = Easing.bezier(0.25, 0.1, 0.25, 1);
const LIST_CONTENT_PADDING_TOP = 6;
const TREE_ANIMATION_TRIM_BUFFER = 72;
const TREE_LIST_MAINTAIN_VISIBLE_CONTENT_POSITION = { disabled: true };

const getTreeRowKey = (item: VirtualizedWorkspaceTreeRow) => item.key;
const getTreeRowType = (item: VirtualizedWorkspaceTreeRow) => item.kind;

function getGroupTotalHeight(
  rows: VirtualizedWorkspaceTreeRow[],
  uri: string,
): number {
  for (const row of rows) {
    for (const group of row.groups) {
      if (group.uri === uri) return group.totalHeight;
    }
  }
  return 0;
}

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

interface GroupProgress {
  height: SharedValue<number>;
  offset: number;
}

interface GroupShift {
  height: SharedValue<number>;
  prefixHeight: number;
}

interface ShiftContribution extends GroupShift {
  end: number;
  totalHeight: number;
  uri: string;
  token: number;
}

interface OmittedRange {
  start: number;
  end: number;
}

interface ActiveSlide {
  mode: "expand" | "collapse";
  trimTargetHeight: number;
  ancestorUris: string[];
  height: SharedValue<number>;
  token: number;
}

interface SlideRuntime {
  token: number;
  started: boolean;
  animating: boolean;
  expectsContent: boolean;
  targetHeight: number;
}

interface WorkspaceTreeRowItemProps {
  row: VirtualizedWorkspaceTreeRow;
  shiftGroups: GroupShift[] | undefined;
  activeSlides: Record<string, ActiveSlide>;
  expandedDirs: Record<string, boolean>;
  collapsedRoots: Record<string, boolean>;
  loadingDirs: Record<string, boolean>;
  appDocumentsUri: string | undefined;
  docsByUri: Map<string, EditorDocument>;
  activeId: string | null;
  openingUri: string | null;
  busy: boolean;
  onToggleDirectory: (uri: string) => void;
  onToggleRoot: (uri: string) => void;
  onRetryDirectory: (uri: string) => void;
  onOpenFile: (entry: WorkspaceEntry) => void;
  onEntryLongPress: (entry: WorkspaceEntry) => void;
  onFolderLongPress: (folder: WorkspaceFolder) => void;
}

function WorkspaceTreeRowItem({
  row,
  shiftGroups,
  activeSlides,
  expandedDirs,
  collapsedRoots,
  loadingDirs,
  appDocumentsUri,
  docsByUri,
  activeId,
  openingUri,
  busy,
  onToggleDirectory,
  onToggleRoot,
  onRetryDirectory,
  onOpenFile,
  onEntryLongPress,
  onFolderLongPress,
}: WorkspaceTreeRowItemProps) {
  const rowGroups = useMemo<GroupProgress[]>(
    () =>
      row.groups.flatMap((group) => {
        const slide = activeSlides[group.uri];
        if (!slide) return [];
        return [{ height: slide.height, offset: group.offset }];
      }),
    [activeSlides, row.groups],
  );

  const animatedHeightStyle = useAnimatedStyle(() => {
    let height = row.height;
    for (let index = 0; index < rowGroups.length; index += 1) {
      const group = rowGroups[index];
      const visibleHeight = group.height.value - group.offset;
      if (visibleHeight <= 0) {
        height = 0;
        break;
      }
      if (visibleHeight < height) height = visibleHeight;
    }
    return { height };
  });

  const animatedShiftStyle = useAnimatedStyle(() => {
    let translateY = 0;
    if (shiftGroups) {
      for (let index = 0; index < shiftGroups.length; index += 1) {
        const group = shiftGroups[index];
        translateY += group.height.value - group.prefixHeight;
      }
    }
    return { transform: [{ translateY }] };
  });

  const paddingLeft = ROW_BASE_PADDING + row.depth * TREE_INDENT;
  let content;

  if (row.kind === "root") {
    const folder = row.folder;
    const expanded = collapsedRoots[folder.uri] !== true;
    const isAppRoot = appDocumentsUri === folder.uri;
    content = (
      <Pressable
        style={({ pressed }) => [
          styles.row,
          styles.rootRow,
          { paddingLeft: ROW_BASE_PADDING },
          pressed && styles.rowPressed,
        ]}
        onPress={() => onToggleRoot(folder.uri)}
        onLongPress={() => onFolderLongPress(folder)}
        delayLongPress={LONG_PRESS_DELAY}
        disabled={busy}
        accessibilityRole="button"
        accessibilityState={{ expanded, disabled: busy }}
        accessibilityHint="Long press for folder options"
        accessibilityLabel={`${isAppRoot ? "App Documents folder" : "Folder"} ${
          folder.name
        }, ${expanded ? "expanded" : "collapsed"}`}
      >
        <Text style={styles.rootChevron}>{expanded ? "▾" : "▸"}</Text>
        <Text
          style={[styles.rootName, isAppRoot && styles.appRootName]}
          numberOfLines={1}
          ellipsizeMode="middle"
        >
          {folder.name}
        </Text>
        {isAppRoot ? <Text style={styles.appRootBadge}>LOCAL</Text> : null}
      </Pressable>
    );
  } else if (row.kind === "entry") {
    const entry = row.entry;
    if (entry.isDirectory) {
      const expanded = expandedDirs[entry.uri] === true;
      const loading = loadingDirs[entry.uri] === true;
      content = (
        <Pressable
          style={({ pressed }) => [
            styles.row,
            { paddingLeft },
            pressed && styles.rowPressed,
          ]}
          onPress={() => onToggleDirectory(entry.uri)}
          onLongPress={() => onEntryLongPress(entry)}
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
    } else {
      const doc = docsByUri.get(entry.uri);
      const active = doc !== undefined && doc.id === activeId;
      const opening = openingUri === entry.uri;
      const badge = fileBadge(entry.name);
      content = (
        <Pressable
          style={({ pressed }) => [
            styles.row,
            { paddingLeft },
            active && styles.rowActive,
            pressed && styles.rowPressed,
          ]}
          onPress={() => onOpenFile(entry)}
          onLongPress={() => onEntryLongPress(entry)}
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
    }
  } else if (row.kind === "loading") {
    content = <FolderLoadingRow paddingLeft={paddingLeft} />;
  } else if (row.kind === "error") {
    content = (
      <Pressable
        style={({ pressed }) => [
          styles.row,
          styles.errorRow,
          { paddingLeft },
          pressed && styles.rowPressed,
        ]}
        onPress={() => onRetryDirectory(row.uri)}
        disabled={busy}
        accessibilityRole="button"
        accessibilityState={{ disabled: busy }}
        accessibilityLabel={`${row.message} Tap to retry`}
      >
        <Text style={styles.treeErrorText} numberOfLines={2}>
          {`${row.message} Tap to retry.`}
        </Text>
      </Pressable>
    );
  } else {
    content = (
      <View style={[styles.row, styles.emptyRow, { paddingLeft }]}>
        <Text style={styles.emptyFolderText}>Empty folder</Text>
      </View>
    );
  }

  return (
    <Animated.View
      style={[styles.flashRow, { height: row.height }, animatedShiftStyle]}
    >
      <Animated.View style={[styles.virtualRow, animatedHeightStyle]}>
        {content}
      </Animated.View>
    </Animated.View>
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
  const reducedMotion = useReducedMotion();
  const { height: windowHeight } = useWindowDimensions();

  const [openingUri, setOpeningUri] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [menuTarget, setMenuTarget] = useState<ExplorerMenuTarget | null>(null);
  const [renameTarget, setRenameTarget] = useState<ExplorerMenuTarget | null>(null);
  const [createTarget, setCreateTarget] = useState<CreateEntryTarget | null>(null);
  const [closingContainers, setClosingContainers] = useState<
    Record<string, boolean>
  >({});
  const [activeSlides, setActiveSlides] = useState<Record<string, ActiveSlide>>({});
  const activeSlidesRef = useRef<Record<string, ActiveSlide>>({});
  const listRef = useRef<FlashListRef<VirtualizedWorkspaceTreeRow>>(null);
  const groupHeightMapRef = useRef(new Map<string, SharedValue<number>>());
  const slideRuntimeRef = useRef(new Map<string, SlideRuntime>());
  const animationTokensRef = useRef(new Map<string, number>());

  useEffect(() => {
    void workspaceExplorerStore.getState().initialize();
  }, []);

  useEffect(() => {
    const groupHeightMap = groupHeightMapRef.current;
    const slideRuntime = slideRuntimeRef.current;
    const animationTokens = animationTokensRef.current;
    return () => {
      for (const height of groupHeightMap.values()) {
        cancelAnimation(height);
      }
      groupHeightMap.clear();
      slideRuntime.clear();
      animationTokens.clear();
      activeSlidesRef.current = {};
    };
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

  const docsByUri = (() => {
    const map = new Map<string, EditorDocument>();
    for (const doc of documents) {
      if (doc.uri) map.set(doc.uri, doc);
    }
    return map;
  })();

  const rootFolders = appDocumentsFolder
    ? [
        appDocumentsFolder,
        ...folders.filter((folder) => folder.uri !== appDocumentsFolder.uri),
      ]
    : folders;

  const renderedExpandedDirs = (() => {
    let changed = false;
    const next = { ...expandedDirs };
    for (const uri of Object.keys(closingContainers)) {
      if (closingContainers[uri] === true && next[uri] !== true) {
        next[uri] = true;
        changed = true;
      }
    }
    return changed ? next : expandedDirs;
  })();

  const renderedCollapsedRoots = (() => {
    let changed = false;
    const next = { ...collapsedRoots };
    for (const uri of Object.keys(closingContainers)) {
      if (closingContainers[uri] === true && next[uri] === true) {
        next[uri] = false;
        changed = true;
      }
    }
    return changed ? next : collapsedRoots;
  })();

  const rows = flattenWorkspaceTreeForList({
    folders: rootFolders,
    entriesByDir,
    expandedDirs: renderedExpandedDirs,
    collapsedRoots: renderedCollapsedRoots,
    loadingDirs,
    errorByDir,
  });

  const omittedRanges: OmittedRange[] = [];
  const shiftContributions: ShiftContribution[] = [];
  for (const [slideUri, slide] of Object.entries(activeSlides)) {
    let firstIndex = -1;
    let endIndex = -1;
    let totalHeight = 0;
    for (let index = 0; index < rows.length; index += 1) {
      const group = rows[index].groups.find((item) => item.uri === slideUri);
      if (!group) continue;
      if (firstIndex === -1) {
        firstIndex = index;
        totalHeight = group.totalHeight;
      }
      endIndex = index + 1;
    }
    if (firstIndex === -1) continue;

    let prefixHeight = 0;
    let keepEnd = firstIndex;
    while (keepEnd < endIndex && prefixHeight < slide.trimTargetHeight) {
      prefixHeight += rows[keepEnd].height;
      keepEnd += 1;
    }
    if (keepEnd < endIndex) {
      omittedRanges.push({ start: keepEnd, end: endIndex });
    } else {
      prefixHeight = totalHeight;
    }
    shiftContributions.push({
      end: endIndex,
      height: slide.height,
      totalHeight,
      prefixHeight,
      uri: slideUri,
      token: slide.token,
    });
  }

  // Shifting rows change their animated worklet inputs when a folder starts or
  // finishes animating. Including those inputs in the FlashList key forces a
  // fresh cell so the initial transform is correct before the first paint.
  const withAnimationKey = (
    row: VirtualizedWorkspaceTreeRow,
    originalIndex: number,
  ): VirtualizedWorkspaceTreeRow => {
    if (shiftContributions.length === 0) return row;
    let signature = "";
    for (let index = 0; index < shiftContributions.length; index += 1) {
      const shift = shiftContributions[index];
      if (originalIndex < shift.end) continue;
      signature += `|${shift.uri}:${shift.token}:${shift.totalHeight}:${shift.prefixHeight}`;
    }
    if (!signature) return row;
    return { ...row, key: `${row.key}${signature}` };
  };

  let displayRows: VirtualizedWorkspaceTreeRow[] = rows;
  let displayOriginalIndices: number[] | null = null;
  if (omittedRanges.length > 0) {
    omittedRanges.sort((first, second) => first.start - second.start);
    const nextRows: VirtualizedWorkspaceTreeRow[] = [];
    const nextIndices: number[] = [];
    let rangeIndex = 0;
    for (let index = 0; index < rows.length; index += 1) {
      while (
        rangeIndex < omittedRanges.length &&
        index >= omittedRanges[rangeIndex].end
      ) {
        rangeIndex += 1;
      }
      const range = omittedRanges[rangeIndex];
      if (range && index >= range.start && index < range.end) continue;
      nextRows.push(withAnimationKey(rows[index], index));
      nextIndices.push(index);
    }
    displayRows = nextRows;
    displayOriginalIndices = nextIndices;
  } else if (shiftContributions.length > 0) {
    displayRows = rows.map((row, index) => withAnimationKey(row, index));
  }

  const prepareTreeLayoutChange = useCallback(() => {
    try {
      // Prevent FlashList from recycling cells into new keys during the
      // folder slide, which would briefly paint a recycled animated style.
      listRef.current?.prepareForLayoutAnimationRender();
    } catch {
      // The native list may not be ready yet; the next render is still safe.
    }
  }, []);

  useEffect(() => {
    return workspaceExplorerStore.subscribe((state, previousState) => {
      if (Object.keys(activeSlidesRef.current).length === 0) return;
      if (
        state.entriesByDir !== previousState.entriesByDir ||
        state.loadingDirs !== previousState.loadingDirs ||
        state.errorByDir !== previousState.errorByDir
      ) {
        // Directory contents can arrive mid-animation and change row heights.
        prepareTreeLayoutChange();
      }
    });
  }, [prepareTreeLayoutChange]);

  const updateActiveSlides = useCallback((next: Record<string, ActiveSlide>) => {
    activeSlidesRef.current = next;
    setActiveSlides(next);
  }, []);

  const removeClosingContainer = useCallback((uri: string) => {
    setClosingContainers((previous) => {
      if (previous[uri] !== true) return previous;
      const next = { ...previous };
      delete next[uri];
      return next;
    });
  }, []);

  const nextAnimationToken = useCallback((uri: string) => {
    const tokens = animationTokensRef.current;
    const token = (tokens.get(uri) ?? 0) + 1;
    tokens.set(uri, token);
    return token;
  }, []);

  const finalizeSlides = useCallback(
    (predicate: (slide: ActiveSlide, uri: string) => boolean) => {
      const current = activeSlidesRef.current;
      const entries = Object.entries(current);
      if (entries.length === 0) return;
      const next = { ...current };
      let changed = false;
      for (const [uri, slide] of entries) {
        if (!predicate(slide, uri)) continue;
        changed = true;
        nextAnimationToken(uri);
        cancelAnimation(slide.height);
        slideRuntimeRef.current.delete(uri);
        groupHeightMapRef.current.delete(uri);
        if (slide.mode === "collapse") removeClosingContainer(uri);
        delete next[uri];
      }
      if (changed) updateActiveSlides(next);
    },
    [nextAnimationToken, removeClosingContainer, updateActiveSlides],
  );

  const finalizeConflictingSlides = useCallback(
    (uri: string, ancestorUris: string[], finalizeSame: boolean) => {
      finalizeSlides((slide, slideUri) => {
        if (slideUri === uri) return finalizeSame;
        return slide.ancestorUris.includes(uri) || ancestorUris.includes(slideUri);
      });
    },
    [finalizeSlides],
  );

  const getSlideStart = useCallback(
    (uri: string) => {
      let ancestorUris: string[] = [];
      let groupStartY: number | null = null;
      let rowBottom = LIST_CONTENT_PADDING_TOP;
      for (const row of rows) {
        rowBottom += row.height;
        const isFolderRow =
          (row.kind === "root" && row.folder.uri === uri) ||
          (row.kind === "entry" &&
            row.entry.isDirectory &&
            row.entry.uri === uri);
        if (!isFolderRow) continue;
        ancestorUris = row.groups.map((group) => group.uri);
        groupStartY = rowBottom;
        break;
      }

      let trimTargetHeight = windowHeight + TREE_ANIMATION_TRIM_BUFFER;
      const list = listRef.current;
      if (groupStartY !== null && list) {
        try {
          const listHeight = list.getWindowSize().height;
          const viewportHeight = listHeight > 0 ? listHeight : windowHeight;
          const absoluteScrollOffset = list.getAbsoluteLastScrollOffset();
          const visibleBelow = Math.max(
            0,
            absoluteScrollOffset + viewportHeight - groupStartY,
          );
          trimTargetHeight = visibleBelow + TREE_ANIMATION_TRIM_BUFFER;
        } catch {
          // Fall back to a viewport-sized prefix if the native list is not ready.
        }
      }
      return { ancestorUris, trimTargetHeight };
    },
    [rows, windowHeight],
  );

  const getGroupHeight = useCallback(
    (uri: string, initialValue = 0): SharedValue<number> => {
      const heightMap = groupHeightMapRef.current;
      const existing = heightMap.get(uri);
      if (existing) return existing;
      const height = makeMutable(initialValue);
      heightMap.set(uri, height);
      return height;
    },
    [],
  );

  const finishSlide = useCallback(
    (uri: string, token: number) => {
      const runtime = slideRuntimeRef.current.get(uri);
      if (runtime?.token === token) slideRuntimeRef.current.delete(uri);
      const current = activeSlidesRef.current;
      if (current[uri]?.token !== token) return;
      prepareTreeLayoutChange();
      const next = { ...current };
      delete next[uri];
      updateActiveSlides(next);
      groupHeightMapRef.current.delete(uri);
      removeClosingContainer(uri);
    },
    [prepareTreeLayoutChange, removeClosingContainer, updateActiveSlides],
  );

  const handleSlideAnimationFinished = useCallback(
    (uri: string, token: number, targetHeight: number) => {
      const runtime = slideRuntimeRef.current.get(uri);
      if (!runtime || runtime.token !== token) return;
      const slide = activeSlidesRef.current[uri];
      if (!slide || slide.token !== token) return;
      if (slide.mode === "expand" && runtime.targetHeight !== targetHeight) {
        return;
      }
      runtime.animating = false;
      if (slide.mode === "expand" && runtime.expectsContent) return;
      finishSlide(uri, token);
    },
    [finishSlide],
  );

  const animateSlide = useCallback(
    (uri: string, slide: ActiveSlide, targetHeight: number) => {
      const runtime = slideRuntimeRef.current.get(uri);
      if (runtime?.token === slide.token) runtime.animating = true;
      slide.height.set(
        withTiming(
          targetHeight,
          { duration: TREE_SLIDE_DURATION, easing: TREE_SLIDE_EASING },
          (finished) => {
            if (finished) {
              runOnJS(handleSlideAnimationFinished)(
                uri,
                slide.token,
                targetHeight,
              );
            }
          },
        ),
      );
    },
    [handleSlideAnimationFinished],
  );

  const startExpandAnimation = (uri: string, expectsContent = false) => {
    prepareTreeLayoutChange();
    const { ancestorUris, trimTargetHeight } = getSlideStart(uri);
    finalizeConflictingSlides(uri, ancestorUris, reducedMotion);
    const token = nextAnimationToken(uri);
    removeClosingContainer(uri);
    if (reducedMotion) {
      const existing = groupHeightMapRef.current.get(uri);
      if (existing) cancelAnimation(existing);
      groupHeightMapRef.current.delete(uri);
      slideRuntimeRef.current.delete(uri);
      return;
    }
    // Height is stored in pixels so a folder can grow (for example when its
    // directory listing finishes loading) without rescaling or jumping.
    const height = getGroupHeight(uri, 0);
    slideRuntimeRef.current.set(uri, {
      token,
      started: false,
      animating: false,
      expectsContent,
      targetHeight: 0,
    });
    updateActiveSlides({
      ...activeSlidesRef.current,
      [uri]: {
        mode: "expand",
        trimTargetHeight,
        ancestorUris,
        height,
        token,
      },
    });
  };

  const startCollapseAnimation = (uri: string) => {
    prepareTreeLayoutChange();
    const { ancestorUris, trimTargetHeight } = getSlideStart(uri);
    const totalHeight = getGroupTotalHeight(rows, uri);
    finalizeConflictingSlides(uri, ancestorUris, reducedMotion);
    const token = nextAnimationToken(uri);
    if (reducedMotion) {
      const existing = groupHeightMapRef.current.get(uri);
      if (existing) cancelAnimation(existing);
      groupHeightMapRef.current.delete(uri);
      slideRuntimeRef.current.delete(uri);
      removeClosingContainer(uri);
      return;
    }
    const height = getGroupHeight(uri, totalHeight);
    setClosingContainers((previous) =>
      previous[uri] === true ? previous : { ...previous, [uri]: true },
    );
    slideRuntimeRef.current.set(uri, {
      token,
      started: false,
      animating: false,
      expectsContent: false,
      targetHeight: 0,
    });
    updateActiveSlides({
      ...activeSlidesRef.current,
      [uri]: {
        mode: "collapse",
        trimTargetHeight,
        ancestorUris,
        height,
        token,
      },
    });
  };

  useLayoutEffect(() => {
    const runtimeMap = slideRuntimeRef.current;
    for (const uri of Array.from(runtimeMap.keys())) {
      if (!activeSlides[uri]) runtimeMap.delete(uri);
    }
    for (const [uri, slide] of Object.entries(activeSlides)) {
      const runtime = runtimeMap.get(uri);
      if (!runtime || runtime.token !== slide.token) continue;
      const totalHeight = getGroupTotalHeight(rows, uri);

      if (slide.mode === "collapse") {
        if (!runtime.started) {
          if (totalHeight <= 0 && slide.height.value <= 0) {
            finishSlide(uri, slide.token);
            continue;
          }
          runtime.started = true;
          runtime.targetHeight = 0;
          animateSlide(uri, slide, 0);
        }
        continue;
      }

      if (totalHeight <= 0) {
        finishSlide(uri, slide.token);
        continue;
      }

      if (!runtime.started) {
        runtime.started = true;
        if (runtime.expectsContent && loadingDirs[uri] !== true) {
          runtime.expectsContent = false;
        }
        runtime.targetHeight = totalHeight;
        animateSlide(uri, slide, totalHeight);
        continue;
      }

      if (runtime.expectsContent) {
        if (loadingDirs[uri] === true) continue;
        runtime.expectsContent = false;
        if (totalHeight !== runtime.targetHeight) {
          runtime.targetHeight = totalHeight;
          animateSlide(uri, slide, totalHeight);
        } else if (!runtime.animating) {
          // The listing resolved to the loading row's height (empty folder,
          // single item, or error). If its slide is still running, let it
          // finish instead of snapping the remaining pixels open.
          finishSlide(uri, slide.token);
        }
        continue;
      }

      if (totalHeight !== runtime.targetHeight) {
        runtime.targetHeight = totalHeight;
        animateSlide(uri, slide, totalHeight);
      }
    }
  }, [activeSlides, rows, loadingDirs, animateSlide, finishSlide]);

  const handleChooseFolder = () => {
    setOpenError(null);
    void workspaceExplorerStore.getState().chooseFolder();
  };

  const handleRefresh = () => {
    setOpenError(null);
    void workspaceExplorerStore.getState().refresh();
  };

  const handleRemoveFolder = (uri: string) => {
    setOpenError(null);
    workspaceExplorerStore.getState().removeFolder(uri);
  };

  const handleToggleRoot = (uri: string) => {
    const explorer = workspaceExplorerStore.getState();
    if (explorer.collapsedRoots[uri] === true) {
      const entriesLoaded = Object.prototype.hasOwnProperty.call(
        explorer.entriesByDir,
        uri,
      );
      startExpandAnimation(uri, !entriesLoaded);
    } else {
      startCollapseAnimation(uri);
    }
    explorer.toggleRoot(uri);
  };

  const handleToggleDirectory = (uri: string) => {
    const explorer = workspaceExplorerStore.getState();
    if (explorer.loadingDirs[uri] === true) return;
    if (explorer.expandedDirs[uri] === true) {
      startCollapseAnimation(uri);
    } else {
      const entriesLoaded = Object.prototype.hasOwnProperty.call(
        explorer.entriesByDir,
        uri,
      );
      startExpandAnimation(uri, !entriesLoaded);
    }
    void explorer.toggleDirectory(uri);
  };

  const handleRetryDirectory = (uri: string) => {
    void workspaceExplorerStore.getState().reloadDirectory(uri);
  };

  const handleOpenFile = async (entry: WorkspaceEntry) => {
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
    }
    setOpeningUri(null);
  };

  const handleOpenFilePress = (entry: WorkspaceEntry) => {
    void handleOpenFile(entry);
  };

  const dismissError = () => {
    setOpenError(null);
    workspaceExplorerStore.getState().clearError();
  };

  const dismissNotice = () => {
    workspaceExplorerStore.getState().clearNotice();
  };

  const closeMenu = () => {
    setMenuTarget(null);
  };

  const openFolderMenu = (folder: WorkspaceFolder) => {
    setMenuTarget({ kind: "root", folder });
  };

  const openEntryMenu = (entry: WorkspaceEntry) => {
    setMenuTarget({ kind: "entry", entry });
  };

  const canPasteInto = (targetUri: string) => {
    if (!clipboard) return false;
    if (!clipboard.isDirectory) return true;
    return !isWorkspaceUriWithin(targetUri, clipboard.uri);
  };

  const handleRenameRequest = (target: ExplorerMenuTarget) => {
    setMenuTarget(null);
    setRenameTarget(target);
  };

  const handleCreateRequest = (target: CreateEntryTarget) => {
    setMenuTarget(null);
    setCreateTarget(target);
  };

  const handleCreateSubmit = (name: string) => {
    const target = createTarget;
    setCreateTarget(null);
    if (!target) return;
    const explorer = workspaceExplorerStore.getState();
    if (target.kind === "file") {
      void explorer.createFile(target.directoryUri, name);
    } else {
      void explorer.createFolder(target.directoryUri, name);
    }
  };

  const handleRenameSubmit = (name: string) => {
    const target = renameTarget;
    setRenameTarget(null);
    if (!target) return;
    if (target.kind === "root") {
      workspaceExplorerStore.getState().renameFolder(target.folder.uri, name);
    } else {
      void workspaceExplorerStore.getState().renameEntry(target.entry, name);
    }
  };

  const handleDeleteRequest = (entry: WorkspaceEntry) => {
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
  };

  const renderTreeRow = ({
    item,
    index,
  }: ListRenderItemInfo<VirtualizedWorkspaceTreeRow>) => {
    const originalIndex = displayOriginalIndices?.[index] ?? index;
    const shiftGroups =
      shiftContributions.length > 0
        ? shiftContributions.filter((shift) => originalIndex >= shift.end)
        : undefined;
    return (
      <WorkspaceTreeRowItem
        row={item}
        shiftGroups={shiftGroups}
        activeSlides={activeSlides}
        expandedDirs={expandedDirs}
        collapsedRoots={collapsedRoots}
        loadingDirs={loadingDirs}
        appDocumentsUri={appDocumentsFolder?.uri}
        docsByUri={docsByUri}
        activeId={activeId}
        openingUri={openingUri}
        busy={busy}
        onToggleDirectory={handleToggleDirectory}
        onToggleRoot={handleToggleRoot}
        onRetryDirectory={handleRetryDirectory}
        onOpenFile={handleOpenFilePress}
        onEntryLongPress={openEntryMenu}
        onFolderLongPress={openFolderMenu}
      />
    );
  };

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

          <FlashList
            ref={listRef}
            style={styles.list}
            contentContainerStyle={styles.listContent}
            data={displayRows}
            keyExtractor={getTreeRowKey}
            renderItem={renderTreeRow}
            getItemType={getTreeRowType}
            maintainVisibleContentPosition={
              TREE_LIST_MAINTAIN_VISIBLE_CONTENT_POSITION
            }
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            showsVerticalScrollIndicator={false}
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
    height: WORKSPACE_TREE_ROW_HEIGHTS.root,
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
  list: {
    flex: 1,
  },
  listContent: {
    paddingTop: LIST_CONTENT_PADDING_TOP,
    paddingBottom: 24,
  },
  flashRow: {
    width: "100%",
  },
  virtualRow: {
    overflow: "hidden",
  },
  row: {
    height: WORKSPACE_TREE_ROW_HEIGHTS.entry,
    flexDirection: "row",
    alignItems: "center",
    paddingRight: 10,
  },
  errorRow: {
    height: WORKSPACE_TREE_ROW_HEIGHTS.error,
  },
  emptyRow: {
    height: WORKSPACE_TREE_ROW_HEIGHTS.empty,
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
    height: WORKSPACE_TREE_ROW_HEIGHTS.loading,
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
    fontSize: 11,
    lineHeight: 14,
    paddingVertical: 3,
  },
});

import { useRef, useEffect, useState, useMemo, useCallback } from "react";
import {
  StyleSheet,
  View,
  TextInput,
  AppState,
  type LayoutChangeEvent,
} from "react-native";
import {
  Canvas,
  Picture,
  Group,
  Rect,
  Line,
  useFonts,
  createPicture,
  vec,
} from "@shopify/react-native-skia";
import { GestureDetector } from "react-native-gesture-handler";
import {
  useSharedValue,
  useDerivedValue,
  useAnimatedReaction,
  runOnJS,
  runOnUI,
} from "react-native-reanimated";
import type { SkPicture } from "@shopify/react-native-skia";

import { EditorStateManager } from "./EditorStateManager";
import {
  createEditorPictures,
  createRendererResources,
  disposeRendererResources,
} from "./SkiaRenderer";
import { useEditorInput, SENTINEL } from "./useEditorInput";
import { useEditorScroll } from "./useEditorScroll";
import { FloatingMenu } from "./FloatingMenu";
import { CursorOverlay } from "./CursorOverlay";
import { EDITOR_THEME } from "./theme";
import { KeyboardAccessoryBar } from "./KeyboardAccessoryBar";
import { useEditorPreferences } from "@/store/useEditorPreferences";

export interface EditorCanvasProps {
  initialContent?: string;
  /** Optional externally owned document state (used by the tab workspace). */
  stateManager?: EditorStateManager;
}

const INITIAL_PICTURE = createPicture(() => {}, { width: 1, height: 1 });

export function EditorCanvas({ initialContent = "", stateManager }: EditorCanvasProps) {
  if (stateManager) {
    return <EditorCanvasInner stateManager={stateManager} />;
  }
  return <StandaloneEditorCanvas initialContent={initialContent} />;
}

function StandaloneEditorCanvas({ initialContent }: { initialContent: string }) {
  const [stateManager, setStateManager] = useState<EditorStateManager | null>(null);
  const loadedContentRef = useRef(initialContent);

  useEffect(() => {
    let created: EditorStateManager | null = null;
    const timer = setTimeout(() => {
      const sm = new EditorStateManager();
      sm.loadContent(loadedContentRef.current);
      created = sm;
      setStateManager(sm);
    }, 0);
    return () => {
      clearTimeout(timer);
      created?.requestDispose();
    };
  }, []);

  useEffect(() => {
    if (!stateManager) return;
    if (loadedContentRef.current === initialContent) return;
    loadedContentRef.current = initialContent;
    stateManager.loadContent(initialContent);
  }, [initialContent, stateManager]);

  if (!stateManager) {
    return <View style={styles.container} />;
  }

  return <EditorCanvasInner stateManager={stateManager} />;
}

function EditorCanvasInner({ stateManager }: { stateManager: EditorStateManager }) {
  const keyboardAccessoryBarMode = useEditorPreferences(
    (state) => state.keyboardAccessoryBarMode,
  );

  const fontProvider = useFonts({
    SpaceMono: [require("../../assets/fonts/SpaceMono-Regular.ttf")],
  });

  const resources = useMemo(
    () => (fontProvider ? createRendererResources(fontProvider) : null),
    [fontProvider],
  );

  const canvasSizeRef = useRef({ width: 0, height: 0 });
  const [canvasLayout, setCanvasLayout] = useState({ width: 0, height: 0 });
  const layoutTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasLaidOutRef = useRef(false);
  const forceApplyPicturesRef = useRef(true);

  const handleLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    const widthChanged = canvasSizeRef.current.width !== width;
    const heightChanged = canvasSizeRef.current.height !== height;
    if (!widthChanged && !heightChanged) return;

    const isFirstLayout = !hasLaidOutRef.current;
    if (width > 0 && height > 0) hasLaidOutRef.current = true;

    canvasSizeRef.current = { width, height };
    setCanvasLayout({ width, height });
    stateManager.setViewport(width, height);

    if (isFirstLayout) {
      // Preserve a restored scroll position instead of snapping to the cursor.
      stateManager.clampScrollOffsetY();
      stateManager.invalidate();
    } else if (widthChanged) {
      if (layoutTimeoutRef.current) clearTimeout(layoutTimeoutRef.current);
      stateManager.scrollToCursor(false);
      stateManager.invalidate();
    } else if (heightChanged) {
      if (layoutTimeoutRef.current) clearTimeout(layoutTimeoutRef.current);
      layoutTimeoutRef.current = setTimeout(() => {
        stateManager.scrollToCursor(false);
        stateManager.invalidate();
      }, 50);
    }
  };

  // ── UI-Thread Shared Values ────────────────────────────────────────────
  const scrollX = useSharedValue(0);
  const scrollY = useSharedValue(0);
  const maxScrollX = useSharedValue(0);
  const maxScrollY = useSharedValue(0);
  const isScrolling = useSharedValue(false);

  const selectionPictureSV = useSharedValue<SkPicture>(INITIAL_PICTURE);
  const contentPictureSV = useSharedValue<SkPicture>(INITIAL_PICTURE);
  const overlayPictureSV = useSharedValue<SkPicture>(INITIAL_PICTURE);
  const gutterPictureSV = useSharedValue<SkPicture>(INITIAL_PICTURE);
  const windowTopYSV = useSharedValue(0);
  const windowLeftXSV = useSharedValue(0);
  const gutterWidthSV = useSharedValue<number>(EDITOR_THEME.gutterWidth);

  const cursorDocX = useSharedValue(0);
  const cursorDocY = useSharedValue(0);
  const cursorVisible = useSharedValue(false);
  const cursorActivity = useSharedValue(0);

  const handlesActive = useSharedValue(false);
  const startHandleX = useSharedValue(0);
  const startHandleY = useSharedValue(0);
  const endHandleX = useSharedValue(0);
  const endHandleY = useSharedValue(0);

  const lastRecordedFirstLine = useSharedValue(1);
  const lastRecordedFirstCol = useSharedValue(0);
  const charWidthSV = useSharedValue(0);

  const [isAppActive, setIsAppActive] = useState(true);

  const canvasWidthSV = useSharedValue(0);
  const canvasHeightSV = useSharedValue(0);
  useEffect(() => {
    canvasWidthSV.set(canvasLayout.width);
    canvasHeightSV.set(canvasLayout.height);
  }, [canvasLayout.width, canvasLayout.height, canvasWidthSV, canvasHeightSV]);

  useEffect(() => {
    if (resources) {
      charWidthSV.set(resources.charWidth);
    }
    return () => {
      disposeRendererResources(resources);
    };
  }, [resources, charWidthSV]);

  // ── GPU Transforms & Dynamic Gutter Clip Rects ─────────────────────────
  const contentTransform = useDerivedValue(() => [
    { translateX: windowLeftXSV.value - scrollX.value },
    { translateY: windowTopYSV.value - scrollY.value },
  ]);

  const gutterTransform = useDerivedValue(() => [
    { translateY: windowTopYSV.value - scrollY.value },
  ]);

  const contentClipRect = useDerivedValue(() => ({
    x: gutterWidthSV.value,
    y: 0,
    width: Math.max(0, canvasWidthSV.value - gutterWidthSV.value),
    height: canvasHeightSV.value,
  }));

  const gutterClipRect = useDerivedValue(() => ({
    x: 0,
    y: 0,
    width: gutterWidthSV.value,
    height: canvasHeightSV.value,
  }));

  const gutterBorderP1 = useDerivedValue(() => vec(gutterWidthSV.value, 0));
  const gutterBorderP2 = useDerivedValue(() => vec(gutterWidthSV.value, canvasHeightSV.value));

  // ── Unified Single-rAF Draw Pipeline with Atomic UI Commit ─────────────
  const pendingScrollRef = useRef<{ x?: number; y?: number }>({});
  const animFrameRef = useRef<number | null>(null);

  const scheduleDraw = useCallback(
    (overrideScrollX?: number, overrideScrollY?: number) => {
      if (overrideScrollX !== undefined || overrideScrollY !== undefined) {
        if (overrideScrollX !== undefined) pendingScrollRef.current.x = overrideScrollX;
        if (overrideScrollY !== undefined) pendingScrollRef.current.y = overrideScrollY;
      } else {
        // An explicit invalidation without scroll overrides must read live SharedValues.
        pendingScrollRef.current = {};
      }
      if (animFrameRef.current !== null) return;

      animFrameRef.current = requestAnimationFrame(() => {
        animFrameRef.current = null;
        const overrides = pendingScrollRef.current;
        pendingScrollRef.current = {};

        const size = canvasSizeRef.current;
        if (!resources || size.width <= 0 || size.height <= 0) return;

        const targetScrollX = overrides.x ?? scrollX.value;
        const targetScrollY = overrides.y ?? scrollY.value;

        const windowRange = stateManager.getWindowedRange(40, targetScrollY);
        const pictures = createEditorPictures(
          stateManager,
          resources,
          size.width,
          size.height,
          windowRange.firstLine,
          windowRange.lastLine,
          targetScrollX,
        );

        stateManager.syncSyntaxRefreshTimer();

        const recFirstLine = Math.max(
          1,
          Math.floor(Math.max(0, targetScrollY - EDITOR_THEME.contentPaddingTop) / EDITOR_THEME.lineHeight) + 1,
        );
        const recFirstCol =
          resources.charWidth > 0 ? Math.max(0, Math.floor(targetScrollX / resources.charWidth)) : 0;

        const forceApply = forceApplyPicturesRef.current;
        if (
          !forceApply &&
          !pictures.contentChanged &&
          !pictures.selectionChanged &&
          !pictures.overlayChanged &&
          !pictures.gutterChanged
        ) {
          return;
        }
        forceApplyPicturesRef.current = false;

        runOnUI(
          (
            cPic: SkPicture,
            sPic: SkPicture,
            oPic: SkPicture,
            gPic: SkPicture,
            topY: number,
            leftX: number,
            gWidth: number,
            firstLine: number,
            firstCol: number,
            contentChanged: boolean,
            selectionChanged: boolean,
            overlayChanged: boolean,
            gutterChanged: boolean,
            applyAll: boolean,
          ) => {
            "worklet";
            windowTopYSV.value = topY;
            windowLeftXSV.value = leftX;
            gutterWidthSV.value = gWidth;
            if (applyAll || contentChanged) contentPictureSV.value = cPic;
            if (applyAll || selectionChanged) selectionPictureSV.value = sPic;
            if (applyAll || overlayChanged) overlayPictureSV.value = oPic;
            if (applyAll || gutterChanged) gutterPictureSV.value = gPic;
            lastRecordedFirstLine.value = firstLine;
            lastRecordedFirstCol.value = firstCol;
          },
        )(
          pictures.contentPicture,
          pictures.selectionPicture,
          pictures.overlayPicture,
          pictures.gutterPicture,
          pictures.windowTopY,
          pictures.windowLeftX,
          pictures.gutterWidth,
          recFirstLine,
          recFirstCol,
          pictures.contentChanged,
          pictures.selectionChanged,
          pictures.overlayChanged,
          pictures.gutterChanged,
          forceApply,
        );
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stateManager, resources],
  );

  // ── Symmetric Vertical + Horizontal Window-Shift Reaction ──────────────
  const triggerWindowShift = useCallback(
    (sx: number, sy: number) => {
      scheduleDraw(sx, sy);
    },
    [scheduleDraw],
  );

  useAnimatedReaction(
    () => {
      const firstVisLine = Math.max(
        1,
        Math.floor(Math.max(0, scrollY.value - EDITOR_THEME.contentPaddingTop) / EDITOR_THEME.lineHeight) + 1,
      );
      const cw = charWidthSV.value;
      const firstVisCol = cw > 0 ? Math.max(0, Math.floor(scrollX.value / cw)) : 0;
      return {
        line: firstVisLine,
        col: firstVisCol,
        sx: scrollX.value,
        sy: scrollY.value,
      };
    },
    (curr) => {
      "worklet";
      const lineShifted = Math.abs(curr.line - lastRecordedFirstLine.value) >= 10;
      const colShifted =
        maxScrollX.value > 0 && Math.abs(curr.col - lastRecordedFirstCol.value) >= 35;
      if (lineShifted || colShifted) {
        lastRecordedFirstLine.set(curr.line);
        lastRecordedFirstCol.set(curr.col);
        runOnJS(triggerWindowShift)(curr.sx, curr.sy);
      }
    },
    [triggerWindowShift],
  );

  const notifyUIOnJS = useCallback(() => {
    stateManager.notifyUI();
    stateManager.notifyViewStateChanged();
  }, [stateManager]);

  useAnimatedReaction(
    () => isScrolling.value,
    (curr, prev) => {
      "worklet";
      if (!curr && prev) {
        runOnJS(notifyUIOnJS)();
      }
    },
    [notifyUIOnJS],
  );

  useEffect(() => {
    if (resources) {
      stateManager.setCharWidth(resources.charWidth);
    }
    const size = canvasSizeRef.current;
    if (size.width > 0 && size.height > 0) {
      stateManager.setViewport(size.width, size.height);
    }

    // Restore this document's scroll position before attaching shared values.
    stateManager.clampScrollOffsetY();
    const restoredScroll = stateManager.scrollOffset;
    scrollX.set(restoredScroll.x);
    scrollY.set(restoredScroll.y);
    stateManager.setScrollSharedValues(scrollX, scrollY, maxScrollX, maxScrollY, isScrolling);

    // A document switch reuses cached pictures; force installing them on the UI thread.
    forceApplyPicturesRef.current = true;

    const syncOverlays = () => {
      const pos = stateManager.getCursorDocPosition();
      const handles = stateManager.getHandleDocPositions();
      const gWidth = stateManager.gutterWidth;
      runOnUI(
        (
          dx: number,
          dy: number,
          vis: boolean,
          gw: number,
          hAct: boolean,
          sx: number,
          sy: number,
          ex: number,
          ey: number,
        ) => {
          "worklet";
          cursorDocX.value = dx;
          cursorDocY.value = dy;
          cursorVisible.value = vis;
          gutterWidthSV.value = gw;
          handlesActive.value = hAct;
          startHandleX.value = sx;
          startHandleY.value = sy;
          endHandleX.value = ex;
          endHandleY.value = ey;
        },
      )(
        pos.docX,
        pos.docY,
        pos.visible,
        gWidth,
        handles.active,
        handles.startX,
        handles.startY,
        handles.endX,
        handles.endY,
      );
    };

    const cleanup = stateManager.setInvalidate(() => {
      syncOverlays();
      scheduleDraw();
    });

    stateManager.setOnCursorActivity(() => {
      cursorActivity.set((v) => v + 1);
    });
    stateManager.setOnProgrammaticScrollEnd(notifyUIOnJS);
    stateManager.setOnResetScroll(() => {
      runOnUI(() => {
        "worklet";
        lastRecordedFirstLine.value = 1;
        lastRecordedFirstCol.value = 0;
      })();
    });

    syncOverlays();
    scheduleDraw();

    const appStateSub = AppState.addEventListener("change", (nextState) => {
      setIsAppActive(nextState === "active");
    });

    return () => {
      cleanup();
      stateManager.setOnCursorActivity(null);
      stateManager.setOnProgrammaticScrollEnd(null);
      stateManager.setOnResetScroll(null);
      if (animFrameRef.current !== null) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
      appStateSub.remove();
      if (layoutTimeoutRef.current) clearTimeout(layoutTimeoutRef.current);
      stateManager.detachScrollSharedValues();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateManager, resources, scheduleDraw]);

  const { inputRef, handleChange, handleKeyPress, handleSelectionChange, focus } =
    useEditorInput(stateManager);

  const { gesture } = useEditorScroll({
    stateManager,
    scrollX,
    scrollY,
    maxScrollX,
    maxScrollY,
    isScrolling,
    handlesActive,
    startHandleX,
    startHandleY,
    endHandleX,
    endHandleY,
    onTap: focus,
  });

  // Register this last so its cleanup (which may dispose a pending-closed
  // document) runs after the editor's input/canvas/reaction cleanups.
  useEffect(() => stateManager.acquireUILifecycle(), [stateManager]);

  if (!fontProvider || !resources) {
    return <View style={styles.container} />;
  }

  return (
    <View style={{ flex: 1 }}>
      <GestureDetector gesture={gesture}>
        <View onLayout={handleLayout} style={styles.container}>
          <Canvas style={StyleSheet.absoluteFill}>
            <Group clip={contentClipRect}>
              <Group transform={contentTransform}>
                <Picture picture={selectionPictureSV} />
                <Picture picture={contentPictureSV} />
                <Picture picture={overlayPictureSV} />
              </Group>
            </Group>

            <Rect
              x={0}
              y={0}
              width={gutterWidthSV}
              height={canvasHeightSV}
              color={EDITOR_THEME.gutterBackground}
            />
            <Line
              p1={gutterBorderP1}
              p2={gutterBorderP2}
              color={EDITOR_THEME.gutterBorder}
              strokeWidth={1}
            />

            <Group clip={gutterClipRect}>
              <Group transform={gutterTransform}>
                <Picture picture={gutterPictureSV} />
              </Group>
            </Group>
          </Canvas>

          <CursorOverlay
            docX={cursorDocX}
            docY={cursorDocY}
            scrollX={scrollX}
            scrollY={scrollY}
            gutterWidth={gutterWidthSV}
            visible={cursorVisible}
            active={isAppActive}
            activityCount={cursorActivity}
          />

          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            <TextInput
              ref={inputRef}
              style={styles.ghostInput}
              defaultValue={SENTINEL}
              onChange={handleChange}
              onKeyPress={handleKeyPress}
              onSelectionChange={handleSelectionChange}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              spellCheck={false}
              blurOnSubmit={false}
              caretHidden
              multiline
            />
          </View>

          <FloatingMenu stateManager={stateManager} isScrolling={isScrolling} />
        </View>
      </GestureDetector>
      {keyboardAccessoryBarMode !== "never" ? (
        <KeyboardAccessoryBar
          stateManager={stateManager}
          alwaysVisible={keyboardAccessoryBarMode === "always"}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: EDITOR_THEME.background,
    overflow: "hidden",
  },
  ghostInput: {
    ...(StyleSheet.absoluteFill as object),
    color: "transparent",
    backgroundColor: "transparent",
    opacity: 0,
    fontSize: 1,
  },
});

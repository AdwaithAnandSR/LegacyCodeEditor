/**
 * useEditorScroll – gesture-based scrolling for the Skia editor canvas.
 *
 * Runs scrolling pan gestures on the UI thread with withDecay momentum,
 * completely decoupled from the JavaScript thread.
 */

import { useMemo, useEffect } from "react";
import type { ComposedGestureType } from "react-native-gesture-handler/lib/typescript/handlers/gestures/gestureComposition";
import { useSharedValue, type SharedValue } from "react-native-reanimated";
import type { EditorStateManager } from "./EditorStateManager";
import { useEditorPreferences } from "@/store/useEditorPreferences";
import { createManagedEditorGestures } from "./editorGestures";

export interface UseEditorScrollOptions {
  stateManager: EditorStateManager;
  scrollX: SharedValue<number>;
  scrollY: SharedValue<number>;
  maxScrollX: SharedValue<number>;
  maxScrollY: SharedValue<number>;
  isScrolling?: SharedValue<boolean>;
  handlesActive: SharedValue<boolean>;
  startHandleX: SharedValue<number>;
  startHandleY: SharedValue<number>;
  endHandleX: SharedValue<number>;
  endHandleY: SharedValue<number>;
  onTap?: () => void;
}

export interface UseEditorScrollReturn {
  /** The composed gesture to attach to `<GestureDetector>`. */
  gesture: ComposedGestureType;
}

export function useEditorScroll({
  stateManager,
  scrollX,
  scrollY,
  maxScrollX,
  maxScrollY,
  isScrolling: externalIsScrolling,
  handlesActive,
  startHandleX,
  startHandleY,
  endHandleX,
  endHandleY,
  onTap,
}: UseEditorScrollOptions): UseEditorScrollReturn {
  const directionalLockEnabled = useEditorPreferences(state => state.directionalLockEnabled);

  const startScrollX = useSharedValue(0);
  const startScrollY = useSharedValue(0);
  const lockedScrollX = useSharedValue(0);
  const lockedScrollY = useSharedValue(0);
  const scrollLock = useSharedValue<'none' | 'horizontal' | 'vertical'>('none');
  const fallbackIsScrolling = useSharedValue(false);
  const isScrolling = externalIsScrolling ?? fallbackIsScrolling;
  const isDraggingHandle = useSharedValue(false);
  const isDecayingX = useSharedValue(false);
  const isDecayingY = useSharedValue(false);
  const wasScrollingSV = useSharedValue(false);

  const { gesture, dispose } = useMemo(
    () =>
      createManagedEditorGestures({
        stateManager,
        directionalLockEnabled,
        scrollX,
        scrollY,
        maxScrollX,
        maxScrollY,
        startScrollX,
        startScrollY,
        lockedScrollX,
        lockedScrollY,
        scrollLock,
        isScrolling,
        isDraggingHandle,
        isDecayingX,
        isDecayingY,
        wasScrollingSV,
        handlesActive,
        startHandleX,
        startHandleY,
        endHandleX,
        endHandleY,
        onTap,
      }),
    [
      stateManager,
      directionalLockEnabled,
      scrollX,
      scrollY,
      maxScrollX,
      maxScrollY,
      startScrollX,
      startScrollY,
      lockedScrollX,
      lockedScrollY,
      scrollLock,
      isScrolling,
      isDraggingHandle,
      isDecayingX,
      isDecayingY,
      wasScrollingSV,
      handlesActive,
      startHandleX,
      startHandleY,
      endHandleX,
      endHandleY,
      onTap,
    ],
  );

  useEffect(() => {
    return () => {
      dispose();
    };
  }, [dispose]);

  return { gesture };
}

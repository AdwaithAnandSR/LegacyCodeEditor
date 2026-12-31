import { Gesture } from "react-native-gesture-handler";
import type { ComposedGestureType } from "react-native-gesture-handler/lib/typescript/handlers/gestures/gestureComposition";
import {
  cancelAnimation,
  withDecay,
  runOnJS,
  type SharedValue,
} from "react-native-reanimated";
import type { EditorStateManager } from "./EditorStateManager";

export interface GestureSessionState {
  panStartY: number;
  panStartX: number;
  panStartTranslation: { x: number; y: number };
  scrollLock: 'vertical' | 'horizontal' | 'none';
  frozenX: number;
  frozenY: number;
  wasScrolling: boolean;
  gestureOwner: 'pan' | 'selection' | null;
  startedInMenu: boolean;
  startedOnHandle: boolean;
  lastTap: { time: number; x: number; y: number };
  dragRafId: number | null;
  pendingDrag: { x: number; y: number } | null;
}

export function createGestureSessionState(): GestureSessionState {
  return {
    panStartY: 0,
    panStartX: 0,
    panStartTranslation: { x: 0, y: 0 },
    scrollLock: 'none',
    frozenX: 0,
    frozenY: 0,
    wasScrolling: false,
    gestureOwner: null,
    startedInMenu: false,
    startedOnHandle: false,
    lastTap: { time: 0, x: 0, y: 0 },
    dragRafId: null,
    pendingDrag: null,
  };
}

export interface CreateEditorGesturesOptions {
  stateManager: EditorStateManager;
  state?: GestureSessionState;
  directionalLockEnabled: boolean;
  scrollX: SharedValue<number>;
  scrollY: SharedValue<number>;
  maxScrollX: SharedValue<number>;
  maxScrollY: SharedValue<number>;
  startScrollX: SharedValue<number>;
  startScrollY: SharedValue<number>;
  lockedScrollX: SharedValue<number>;
  lockedScrollY: SharedValue<number>;
  scrollLock: SharedValue<'none' | 'horizontal' | 'vertical'>;
  isScrolling: SharedValue<boolean>;
  isDraggingHandle: SharedValue<boolean>;
  isDecayingX: SharedValue<boolean>;
  isDecayingY: SharedValue<boolean>;
  wasScrollingSV: SharedValue<boolean>;
  handlesActive: SharedValue<boolean>;
  startHandleX: SharedValue<number>;
  startHandleY: SharedValue<number>;
  endHandleX: SharedValue<number>;
  endHandleY: SharedValue<number>;
  onTap?: () => void;
}

export interface ManagedEditorGestures {
  gesture: ComposedGestureType;
  dispose: () => void;
}

export function createManagedEditorGestures({
  stateManager,
  state: providedState,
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
}: CreateEditorGesturesOptions): ManagedEditorGestures {
  const state = providedState ?? createGestureSessionState();

  const clearScrollTargetOnJS = () => {
    stateManager.clearScrollTarget();
  };

  const startHandleDragOnJS = (handle: 'start' | 'end') => {
    stateManager.activeHandle = handle;
    stateManager.isDraggingSelection = true;
  };

  const handleDragUpdate = (x: number, y: number) => {
    state.pendingDrag = { x, y };
    if (state.dragRafId !== null) return;
    state.dragRafId = requestAnimationFrame(() => {
      state.dragRafId = null;
      const pt = state.pendingDrag;
      state.pendingDrag = null;
      if (pt && stateManager.isDraggingSelection) {
        stateManager.handleHandleDrag(pt.x, pt.y);
      }
    });
  };

  const handleDragEnd = () => {
    if (state.dragRafId !== null) {
      cancelAnimationFrame(state.dragRafId);
      state.dragRafId = null;
    }
    if (state.pendingDrag) {
      const pt = state.pendingDrag;
      state.pendingDrag = null;
      stateManager.handleHandleDrag(pt.x, pt.y);
    }
    stateManager.activeHandle = null;
    stateManager.isDraggingSelection = false;
    stateManager.invalidate();
  };

  const startSelectionOnJS = (x: number, y: number, wasScrolling: boolean) => {
    state.gestureOwner = 'selection';
    state.wasScrolling = wasScrolling;
    stateManager.clearScrollTarget();

    const handle = stateManager.getHandleAt(x, y);
    if (handle) {
      stateManager.activeHandle = handle;
      stateManager.isDraggingSelection = true;
      return;
    }

    const pos = stateManager.getLineColumn(x, y);
    if (
      stateManager.selection &&
      stateManager.selection.startLine === stateManager.selection.endLine &&
      stateManager.selection.startColumn === stateManager.selection.endColumn &&
      stateManager.selection.startLine === pos.line &&
      stateManager.selection.startColumn === pos.column
    ) {
      return;
    }

    stateManager.isDraggingSelection = true;
    stateManager.handleSelectionStart(x, y);
  };

  const updateSelectionOnJS = (x: number, y: number) => {
    if (!stateManager.isDraggingSelection) return;
    if (stateManager.activeHandle) {
      stateManager.handleHandleDrag(x, y);
      return;
    }
    stateManager.handleSelectionUpdate(x, y);
  };

  const finishSelectionOnJS = () => {
    // The long-press selection gesture fails whenever the scroll/handle pan gesture wins
    // the Exclusive composition. Only tear down document state that this gesture owns;
    // otherwise the failed long-press finalize would abort an active handle drag.
    if (state.gestureOwner !== 'selection') return;
    stateManager.isDraggingSelection = false;
    stateManager.activeHandle = null;
    stateManager.handleSelectionEnd();
    state.gestureOwner = null;
  };

  const handleTapOnJS = (x: number, y: number, wasScrolling: boolean) => {
    state.startedInMenu = stateManager.isPointInFloatingMenu(x, y);
    if (state.startedInMenu) return;

    if (!wasScrolling) {
      const handle = stateManager.getHandleAt(x, y);
      if (handle) {
        stateManager.floatingMenuVisible = true;
        stateManager.invalidate();
        return;
      }

      const now = Date.now();
      const dx = Math.abs(x - state.lastTap.x);
      const dy = Math.abs(y - state.lastTap.y);

      // Detect double tap: within 300ms and finger didn't move too far
      if (now - state.lastTap.time < 300 && dx < 30 && dy < 30) {
        stateManager.handleWordSelection(x, y);
        state.lastTap.time = 0;
      } else {
        stateManager.handleTap(x, y);
        state.lastTap = { time: now, x, y };
      }

      onTap?.();
    }
  };

  // 1. UI-Thread Momentum Scrolling Pan Gesture
  const panGesture = Gesture.Pan()
    .onBegin((e) => {
      "worklet";
      cancelAnimation(scrollX);
      cancelAnimation(scrollY);
      isDecayingX.value = false;
      isDecayingY.value = false;
      isDraggingHandle.value = false;

      if (handlesActive.value) {
        const sX = startHandleX.value - scrollX.value;
        const sY = startHandleY.value - scrollY.value;
        const eX = endHandleX.value - scrollX.value;
        const eY = endHandleY.value - scrollY.value;
        const distStart = Math.hypot(e.x - sX, e.y - sY);
        const distEnd = Math.hypot(e.x - eX, e.y - eY);
        const HIT_RADIUS = 45;
        if (distStart < HIT_RADIUS && distStart <= distEnd) {
          isDraggingHandle.value = true;
          runOnJS(startHandleDragOnJS)('start');
        } else if (distEnd < HIT_RADIUS) {
          isDraggingHandle.value = true;
          runOnJS(startHandleDragOnJS)('end');
        }
      }
    })
    .onStart(() => {
      "worklet";
      startScrollX.value = scrollX.value;
      startScrollY.value = scrollY.value;
      lockedScrollX.value = scrollX.value;
      lockedScrollY.value = scrollY.value;
      scrollLock.value = 'none';
      if (!isDraggingHandle.value) {
        isScrolling.value = true;
        runOnJS(clearScrollTargetOnJS)();
      }
    })
    .onUpdate((e) => {
      "worklet";
      if (isDraggingHandle.value) {
        runOnJS(handleDragUpdate)(e.x, e.y);
        return;
      }

      let activeDx = e.translationX;
      let activeDy = e.translationY;

      if (directionalLockEnabled && scrollLock.value === 'none') {
        const dx = Math.abs(activeDx);
        const dy = Math.abs(activeDy);
        if (dx > 8 && dx > dy * 1.5) {
          scrollLock.value = 'horizontal';
          // Freeze the inactive axis where it is now instead of snapping back to gesture start.
          lockedScrollY.value = scrollY.value;
        } else if (dy > 8 && dy > dx * 1.5) {
          scrollLock.value = 'vertical';
          lockedScrollX.value = scrollX.value;
        }
      }

      if (scrollLock.value === 'vertical') {
        activeDx = 0;
      } else if (scrollLock.value === 'horizontal') {
        activeDy = 0;
      }

      const baseX = scrollLock.value === 'vertical' ? lockedScrollX.value : startScrollX.value;
      const baseY = scrollLock.value === 'horizontal' ? lockedScrollY.value : startScrollY.value;
      const targetX = baseX - activeDx;
      const targetY = baseY - activeDy;

      scrollX.value = Math.max(0, Math.min(maxScrollX.value, targetX));
      scrollY.value = Math.max(0, Math.min(maxScrollY.value, targetY));
    })
    .onEnd((e) => {
      "worklet";
      if (isDraggingHandle.value) {
        isDraggingHandle.value = false;
        isScrolling.value = false;
        runOnJS(handleDragEnd)();
        return;
      }

      const velX = scrollLock.value === 'vertical' ? 0 : e.velocityX;
      const velY = scrollLock.value === 'horizontal' ? 0 : e.velocityY;

      const shouldDecayX = Math.abs(velX) > 60;
      const shouldDecayY = Math.abs(velY) > 60;

      if (!shouldDecayX && !shouldDecayY) {
        isScrolling.value = false;
        return;
      }

      if (shouldDecayX) {
        isDecayingX.value = true;
        scrollX.value = withDecay(
          {
            velocity: -velX,
            clamp: [0, maxScrollX.value],
          },
          (finished) => {
            "worklet";
            isDecayingX.value = false;
            if (!isDecayingY.value) {
              isScrolling.value = false;
            }
          }
        );
      }

      if (shouldDecayY) {
        isDecayingY.value = true;
        scrollY.value = withDecay(
          {
            velocity: -velY,
            clamp: [0, maxScrollY.value],
          },
          (finished) => {
            "worklet";
            isDecayingY.value = false;
            if (!isDecayingX.value) {
              isScrolling.value = false;
            }
          }
        );
      }
    })
    .onFinalize(() => {
      "worklet";
      if (isDraggingHandle.value) {
        isDraggingHandle.value = false;
        isScrolling.value = false;
        runOnJS(handleDragEnd)();
      }
      // A cancelled pan never reaches onEnd; do not leave isScrolling stuck true.
      if (!isDecayingX.value && !isDecayingY.value) {
        isScrolling.value = false;
      }
    })
    .minDistance(5);

  // 2. Long-Press Selection Gesture (UI-thread worklets; JS handles document work)
  const selectionPanGesture = Gesture.Pan()
    .activateAfterLongPress(300)
    .onStart((e) => {
      "worklet";
      const wasScrolling =
        isScrolling.value || isDecayingX.value || isDecayingY.value;
      cancelAnimation(scrollX);
      cancelAnimation(scrollY);
      isDecayingX.value = false;
      isDecayingY.value = false;
      isScrolling.value = false;
      runOnJS(startSelectionOnJS)(e.x, e.y, wasScrolling);
    })
    .onUpdate((e) => {
      "worklet";
      runOnJS(updateSelectionOnJS)(e.x, e.y);
    })
    .onFinalize(() => {
      "worklet";
      runOnJS(finishSelectionOnJS)();
    });

  // 3. Instant Tap Gesture
  const tapGesture = Gesture.Tap()
    .onBegin(() => {
      "worklet";
      wasScrollingSV.set(isScrolling.value || isDecayingX.value || isDecayingY.value);
    })
    .onEnd((e) => {
      "worklet";
      const wasScrolling = wasScrollingSV.value;
      wasScrollingSV.set(false);
      cancelAnimation(scrollX);
      cancelAnimation(scrollY);
      isDecayingX.value = false;
      isDecayingY.value = false;
      isScrolling.value = false;
      runOnJS(handleTapOnJS)(e.x, e.y, wasScrolling);
    });

  const dispose = () => {
    if (state.dragRafId !== null) {
      cancelAnimationFrame(state.dragRafId);
      state.dragRafId = null;
    }
    state.pendingDrag = null;
  };

  return {
    gesture: Gesture.Exclusive(selectionPanGesture, panGesture, tapGesture),
    dispose,
  };
}

export function createEditorGestures(options: CreateEditorGesturesOptions): ComposedGestureType {
  return createManagedEditorGestures(options).gesture;
}

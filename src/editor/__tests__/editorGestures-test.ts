import type { SharedValue } from "react-native-reanimated";
import { cancelAnimation, withDecay } from "react-native-reanimated";

import type { EditorStateManager } from "../EditorStateManager";
import {
  createGestureSessionState,
  createManagedEditorGestures,
  type CreateEditorGesturesOptions,
} from "../editorGestures";

type MockGestureHandler = (event: MockGestureEvent) => void;

interface MockGestureEvent {
  x: number;
  y: number;
  translationX: number;
  translationY: number;
  velocityX: number;
  velocityY: number;
}

interface MockGestureBuilder {
  kind: string;
  handlers: Record<string, MockGestureHandler>;
  runOnJSCalls: boolean[];
  onBegin(fn: MockGestureHandler): MockGestureBuilder;
  onStart(fn: MockGestureHandler): MockGestureBuilder;
  onUpdate(fn: MockGestureHandler): MockGestureBuilder;
  onEnd(fn: MockGestureHandler): MockGestureBuilder;
  onFinalize(fn: MockGestureHandler): MockGestureBuilder;
  activateAfterLongPress(duration: number): MockGestureBuilder;
  runOnJS(enabled: boolean): MockGestureBuilder;
  minDistance(distance: number): MockGestureBuilder;
}

interface ComposedMockGesture {
  gestures: MockGestureBuilder[];
}

jest.mock("react-native-gesture-handler", () => {
  const makeBuilder = (kind: string): MockGestureBuilder => {
    const handlers: Record<string, MockGestureHandler> = {};
    const builder: MockGestureBuilder = {
      kind,
      handlers,
      runOnJSCalls: [],
      onBegin(fn) {
        handlers.onBegin = fn;
        return builder;
      },
      onStart(fn) {
        handlers.onStart = fn;
        return builder;
      },
      onUpdate(fn) {
        handlers.onUpdate = fn;
        return builder;
      },
      onEnd(fn) {
        handlers.onEnd = fn;
        return builder;
      },
      onFinalize(fn) {
        handlers.onFinalize = fn;
        return builder;
      },
      activateAfterLongPress() {
        return builder;
      },
      runOnJS(enabled) {
        builder.runOnJSCalls.push(enabled);
        return builder;
      },
      minDistance() {
        return builder;
      },
    };
    return builder;
  };

  return {
    Gesture: {
      Pan: jest.fn(() => makeBuilder("Pan")),
      Tap: jest.fn(() => makeBuilder("Tap")),
      Exclusive: jest.fn((...gestures: MockGestureBuilder[]) => ({ gestures })),
    },
  };
});

jest.mock("react-native-reanimated", () => ({
  cancelAnimation: jest.fn(),
  withDecay: jest.fn(
    (config: unknown, callback?: (finished: boolean) => void) => ({
      config,
      callback,
    }),
  ),
  runOnJS: jest.fn((fn: () => void) => fn),
}));

function shared<T>(initial: T): SharedValue<T> {
  return { value: initial } as unknown as SharedValue<T>;
}

function panEvent(
  overrides: Partial<MockGestureEvent> = {},
): MockGestureEvent {
  return {
    x: 0,
    y: 0,
    translationX: 0,
    translationY: 0,
    velocityX: 0,
    velocityY: 0,
    ...overrides,
  };
}

function makeSharedValues() {
  return {
    scrollX: shared(100),
    scrollY: shared(50),
    maxScrollX: shared(500),
    maxScrollY: shared(500),
    startScrollX: shared(0),
    startScrollY: shared(0),
    lockedScrollX: shared(0),
    lockedScrollY: shared(0),
    scrollLock: shared<"none" | "horizontal" | "vertical">("none"),
    isScrolling: shared(false),
    isDraggingHandle: shared(false),
    isDecayingX: shared(false),
    isDecayingY: shared(false),
    wasScrollingSV: shared(false),
    handlesActive: shared(false),
    startHandleX: shared(0),
    startHandleY: shared(0),
    endHandleX: shared(0),
    endHandleY: shared(0),
  };
}

function makeFakeStateManager() {
  return {
    isDraggingSelection: false,
    activeHandle: null as "start" | "end" | null,
    selection: null as {
      startLine: number;
      startColumn: number;
      endLine: number;
      endColumn: number;
    } | null,
    floatingMenuVisible: true,
    clearScrollTarget: jest.fn(),
    handleHandleDrag: jest.fn(),
    getHandleAt: jest.fn(() => null as "start" | "end" | null),
    getLineColumn: jest.fn(() => ({ line: 1, column: 2 })),
    handleSelectionStart: jest.fn(),
    handleSelectionUpdate: jest.fn(),
    handleSelectionEnd: jest.fn(),
    invalidate: jest.fn(),
    isPointInFloatingMenu: jest.fn(() => false),
    handleTap: jest.fn(),
    handleWordSelection: jest.fn(),
  };
}

function setupGestures(state?: ReturnType<typeof createGestureSessionState>) {
  const sharedValues = makeSharedValues();
  const fakeStateManager = makeFakeStateManager();
  const options: CreateEditorGesturesOptions = {
    stateManager: fakeStateManager as unknown as EditorStateManager,
    state,
    directionalLockEnabled: true,
    ...sharedValues,
  };
  const managed = createManagedEditorGestures(options);
  const composed = managed.gesture as unknown as ComposedMockGesture;
  const [selectionGesture, panGesture] = composed.gestures;
  return {
    sharedValues,
    fakeStateManager,
    managed,
    selectionGesture,
    panGesture,
  };
}

function invoke(
  gesture: MockGestureBuilder,
  name: string,
  event: MockGestureEvent = panEvent(),
) {
  const handler = gesture.handlers[name];
  expect(handler).toBeDefined();
  handler?.(event);
}

const withDecayMock = withDecay as jest.MockedFunction<typeof withDecay>;
const cancelAnimationMock = cancelAnimation as jest.MockedFunction<
  typeof cancelAnimation
>;

beforeEach(() => {
  withDecayMock.mockClear();
  cancelAnimationMock.mockClear();
});

describe("editor gestures", () => {
  test("horizontal lock freezes the current Y position and suppresses Y decay", () => {
    const { sharedValues, fakeStateManager, panGesture } = setupGestures();
    sharedValues.scrollX.value = 100;
    sharedValues.scrollY.value = 50;

    invoke(panGesture, "onStart");
    expect(fakeStateManager.clearScrollTarget).toHaveBeenCalledTimes(1);
    expect(sharedValues.startScrollX.value).toBe(100);
    expect(sharedValues.startScrollY.value).toBe(50);
    expect(sharedValues.isScrolling.value).toBe(true);

    invoke(
      panGesture,
      "onUpdate",
      panEvent({ translationX: 3, translationY: 3 }),
    );
    expect(sharedValues.scrollLock.value).toBe("none");
    expect(sharedValues.scrollX.value).toBe(97);
    expect(sharedValues.scrollY.value).toBe(47);

    invoke(
      panGesture,
      "onUpdate",
      panEvent({ translationX: 20, translationY: 4 }),
    );
    expect(sharedValues.scrollLock.value).toBe("horizontal");
    expect(sharedValues.lockedScrollY.value).toBe(47);
    expect(sharedValues.scrollX.value).toBe(80);
    expect(sharedValues.scrollY.value).toBe(47);

    invoke(
      panGesture,
      "onUpdate",
      panEvent({ translationX: 20, translationY: 80 }),
    );
    expect(sharedValues.scrollX.value).toBe(80);
    expect(sharedValues.scrollY.value).toBe(47);

    invoke(
      panGesture,
      "onEnd",
      panEvent({ velocityX: 500, velocityY: 500 }),
    );
    expect(withDecayMock).toHaveBeenCalledTimes(1);
    expect(withDecayMock.mock.calls[0]?.[0]).toMatchObject({
      velocity: -500,
      clamp: [0, 500],
    });
    expect(sharedValues.isDecayingX.value).toBe(true);
    expect(sharedValues.isDecayingY.value).toBe(false);
    expect(sharedValues.isScrolling.value).toBe(true);

    withDecayMock.mock.calls[0]?.[1]?.(true);
    expect(sharedValues.isDecayingX.value).toBe(false);
    expect(sharedValues.isScrolling.value).toBe(false);

    invoke(panGesture, "onFinalize");
    expect(sharedValues.isScrolling.value).toBe(false);
  });

  test("vertical lock freezes the current X position", () => {
    const { sharedValues, panGesture } = setupGestures();
    sharedValues.scrollX.value = 100;
    sharedValues.scrollY.value = 50;

    invoke(panGesture, "onStart");
    invoke(
      panGesture,
      "onUpdate",
      panEvent({ translationX: 3, translationY: 3 }),
    );
    expect(sharedValues.scrollX.value).toBe(97);
    expect(sharedValues.scrollY.value).toBe(47);

    invoke(
      panGesture,
      "onUpdate",
      panEvent({ translationX: 4, translationY: 20 }),
    );
    expect(sharedValues.scrollLock.value).toBe("vertical");
    expect(sharedValues.lockedScrollX.value).toBe(97);
    expect(sharedValues.scrollX.value).toBe(97);
    expect(sharedValues.scrollY.value).toBe(30);

    invoke(
      panGesture,
      "onUpdate",
      panEvent({ translationX: 80, translationY: 20 }),
    );
    expect(sharedValues.scrollX.value).toBe(97);
    expect(sharedValues.scrollY.value).toBe(30);
  });

  test("long-press selection finalizes once and clears drag state", () => {
    const state = createGestureSessionState();
    const {
      fakeStateManager,
      selectionGesture: selection,
    } = setupGestures(state);

    expect(selection.runOnJSCalls).not.toContain(true);
    invoke(selection, "onStart", panEvent({ x: 10, y: 20 }));
    expect(state.gestureOwner).toBe("selection");
    expect(fakeStateManager.handleSelectionStart).toHaveBeenCalledWith(10, 20);

    fakeStateManager.isDraggingSelection = true;
    invoke(selection, "onUpdate", panEvent({ x: 30, y: 40 }));
    expect(fakeStateManager.handleSelectionUpdate).toHaveBeenCalledWith(30, 40);

    invoke(selection, "onFinalize");
    expect(state.gestureOwner).toBeNull();
    expect(fakeStateManager.isDraggingSelection).toBe(false);
    expect(fakeStateManager.activeHandle).toBeNull();
    expect(fakeStateManager.handleSelectionEnd).toHaveBeenCalledTimes(1);

    invoke(selection, "onFinalize");
    expect(fakeStateManager.handleSelectionEnd).toHaveBeenCalledTimes(1);
  });

  test("failed long-press gesture does not abort an active selection handle drag", () => {
    const state = createGestureSessionState();
    const {
      sharedValues,
      fakeStateManager,
      selectionGesture: selection,
      panGesture,
    } = setupGestures(state);
    sharedValues.handlesActive.value = true;
    sharedValues.scrollX.value = 0;
    sharedValues.scrollY.value = 0;
    sharedValues.startHandleX.value = 60;
    sharedValues.startHandleY.value = 43;
    sharedValues.endHandleX.value = 100;
    sharedValues.endHandleY.value = 43;

    let scheduledFrame: FrameRequestCallback | null = null;
    const rafSpy = jest
      .spyOn(globalThis, "requestAnimationFrame")
      .mockImplementation((callback) => {
        scheduledFrame = callback;
        return 1;
      });

    try {
      invoke(panGesture, "onBegin", panEvent({ x: 100, y: 43 }));
      expect(fakeStateManager.activeHandle).toBe("end");
      expect(fakeStateManager.isDraggingSelection).toBe(true);

      // The long-press selection gesture always fails when the handle pan wins Exclusive.
      invoke(selection, "onFinalize");
      expect(fakeStateManager.activeHandle).toBe("end");
      expect(fakeStateManager.isDraggingSelection).toBe(true);
      expect(fakeStateManager.handleSelectionEnd).not.toHaveBeenCalled();

      invoke(panGesture, "onStart");
      invoke(panGesture, "onUpdate", panEvent({ x: 120, y: 43 }));
      expect(scheduledFrame).not.toBeNull();
      const frame = scheduledFrame as FrameRequestCallback | null;
      scheduledFrame = null;
      frame?.(0);
      expect(fakeStateManager.handleHandleDrag).toHaveBeenCalledWith(120, 43);

      invoke(panGesture, "onEnd", panEvent({ x: 120, y: 43 }));
      expect(fakeStateManager.activeHandle).toBeNull();
      expect(fakeStateManager.isDraggingSelection).toBe(false);
    } finally {
      rafSpy.mockRestore();
    }
  });
});

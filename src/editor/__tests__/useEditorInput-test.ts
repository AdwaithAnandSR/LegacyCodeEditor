import React from "react";

import type { EditorStateManager } from "../EditorStateManager";
import { SENTINEL, useEditorInput } from "../useEditorInput";

const { renderToStaticMarkup } = jest.requireActual("react-dom/server") as {
  renderToStaticMarkup: (node: React.ReactElement) => string;
};

jest.mock("react-native", () => ({
  Platform: { OS: "android" },
}));

jest.mock("react-native-keyboard-controller", () => ({
  KeyboardController: {
    isVisible: () => false,
    state: () => ({ height: 0 }),
  },
  useKeyboardHandler: () => undefined,
}));

jest.mock("react-native-reanimated", () => ({
  runOnJS: (fn: (...args: unknown[]) => unknown) => fn,
}));

interface HarnessApi {
  inputRef: { current: FakeTextInput | null };
  handleChange: (event: {
    nativeEvent: { text: string; selection: { start: number; end: number } };
  }) => void;
  handleSelectionChange: (event: {
    nativeEvent: { selection: { start: number; end: number } };
  }) => void;
}

interface FakeTextInput {
  setSelection: jest.Mock;
  setNativeProps: jest.Mock;
}

interface FakeStateManager {
  content: string;
  cursor: number;
  backspace: jest.Mock;
  insertAtCursor: jest.Mock;
  replaceBeforeCursor: jest.Mock;
  moveCursorHorizontal: jest.Mock;
  getNormalizedSelection: () => null;
  setClearOSBuffer: jest.Mock;
  setKeyboardMetrics: jest.Mock;
  scrollToCursor: jest.Mock;
  invalidate: jest.Mock;
}

function createFakeManager(content: string): FakeStateManager {
  const manager: FakeStateManager = {
    content,
    cursor: content.length,
    backspace: jest.fn((count = 1) => {
      const from = Math.max(0, manager.cursor - count);
      manager.content =
        manager.content.slice(0, from) + manager.content.slice(manager.cursor);
      manager.cursor = from;
    }),
    insertAtCursor: jest.fn((text: string) => {
      manager.content =
        manager.content.slice(0, manager.cursor) +
        text +
        manager.content.slice(manager.cursor);
      manager.cursor += text.length;
    }),
    replaceBeforeCursor: jest.fn((count: number, text: string) => {
      const from = Math.max(0, manager.cursor - count);
      manager.content =
        manager.content.slice(0, from) + text + manager.content.slice(manager.cursor);
      manager.cursor = from + text.length;
    }),
    moveCursorHorizontal: jest.fn((steps: number) => {
      manager.cursor = Math.max(
        0,
        Math.min(manager.content.length, manager.cursor + steps),
      );
    }),
    getNormalizedSelection: () => null,
    setClearOSBuffer: jest.fn(),
    setKeyboardMetrics: jest.fn(),
    scrollToCursor: jest.fn(),
    invalidate: jest.fn(),
  };
  return manager;
}

describe("useEditorInput held backspace reset echoes", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest
      .spyOn(globalThis, "requestAnimationFrame")
      .mockImplementation(() => 1);
    jest.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  test("ignores stale programmatic selection echoes after held backspace clears a pending reset", () => {
    const manager = createFakeManager("x".repeat(200));
    const apiRef: { current: HarnessApi | null } = { current: null };

    function Harness() {
      apiRef.current = useEditorInput(
        manager as unknown as EditorStateManager,
      ) as unknown as HarnessApi;
      return null;
    }

    renderToStaticMarkup(React.createElement(Harness));

    const input: FakeTextInput = {
      setSelection: jest.fn(),
      setNativeProps: jest.fn(),
    };
    apiRef.current!.inputRef.current = input;
    const api = apiRef.current!;

    // Hidden buffer starts at SENTINEL_A (160 chars) with caret centered at 80.
    let hiddenText = SENTINEL;
    let hiddenCaret = 80;

    const sendBackspace = () => {
      hiddenText = hiddenText.slice(0, hiddenCaret - 1) + hiddenText.slice(hiddenCaret);
      hiddenCaret -= 1;
      api.handleChange({
        nativeEvent: {
          text: hiddenText,
          selection: { start: hiddenCaret, end: hiddenCaret },
        },
      });
    };

    // Hold Backspace until the left sentinel headroom drops below 20 and forces a reset.
    for (let i = 0; i < 61; i++) {
      sendBackspace();
    }
    expect(manager.cursor).toBe(200 - 61);
    expect(manager.content).toHaveLength(200 - 61);

    // Let the deferred reset dispatch to the native input. The caret already has 80 chars of
    // right tail, so Android does not need a pre-move to end and preserves the centered offset.
    jest.advanceTimersByTime(0);
    expect(input.setSelection).not.toHaveBeenCalled();
    expect(input.setNativeProps).toHaveBeenCalledWith({
      text: expect.any(String),
      selection: { start: 80, end: 80 },
    });

    // Native applies the reset and preserves the old caret's 80-char offset from the end.
    const resetSentinel = input.setNativeProps.mock.calls.at(-1)![0]
      .text as string;
    expect(resetSentinel).toHaveLength(160);
    hiddenText = resetSentinel;
    hiddenCaret = 80;
    sendBackspace();
    expect(manager.cursor).toBe(200 - 62);

    // Delayed selection echoes from the reset commands arrive now. They must not be treated as
    // cursor slides that move the editor cursor without deleting text.
    for (const position of [99, 160, 80]) {
      api.handleSelectionChange({
        nativeEvent: { selection: { start: position, end: position } },
      });
    }

    expect(manager.moveCursorHorizontal).not.toHaveBeenCalled();
    expect(manager.cursor).toBe(200 - 62);
    expect(manager.content).toHaveLength(200 - 62);

    // The next real Backspace precedes its selection-change event with a matching onChange.
    sendBackspace();
    api.handleSelectionChange({
      nativeEvent: { selection: { start: hiddenCaret, end: hiddenCaret } },
    });
    expect(manager.moveCursorHorizontal).not.toHaveBeenCalled();
    expect(manager.cursor).toBe(200 - 63);
    expect(manager.content).toHaveLength(200 - 63);
  });

  test("does not reschedule a reset for every backspace when reset text mounts before its caret RAF", () => {
    const manager = createFakeManager("x".repeat(200));
    const apiRef: { current: HarnessApi | null } = { current: null };

    function Harness() {
      apiRef.current = useEditorInput(
        manager as unknown as EditorStateManager,
      ) as unknown as HarnessApi;
      return null;
    }

    renderToStaticMarkup(React.createElement(Harness));

    const input: FakeTextInput = {
      setSelection: jest.fn(),
      setNativeProps: jest.fn(),
    };
    apiRef.current!.inputRef.current = input;
    const api = apiRef.current!;

    let hiddenText = SENTINEL;
    let hiddenCaret = 80;
    const sendBackspace = () => {
      hiddenText = hiddenText.slice(0, hiddenCaret - 1) + hiddenText.slice(hiddenCaret);
      hiddenCaret -= 1;
      api.handleChange({
        nativeEvent: {
          text: hiddenText,
          selection: { start: hiddenCaret, end: hiddenCaret },
        },
      });
    };

    for (let i = 0; i < 61; i++) sendBackspace();
    jest.advanceTimersByTime(0);
    expect(input.setNativeProps).toHaveBeenCalledTimes(1);

    // Simulate the reset text mounting with its selection still at the buffer end, then a held
    // Backspace deleting there before the RAF can move it to 80. Deriving the pre-edit caret
    // from nativeCaret must see 160 (not the stale target 80), avoiding a false "no right
    // headroom" reset on every subsequent key and the self-sustaining reset loop that could
    // strand the hidden caret at 0.
    const resetSentinel = input.setNativeProps.mock.calls[0][0].text as string;
    hiddenText = resetSentinel.slice(0, 159);
    hiddenCaret = 159;
    api.handleChange({
      nativeEvent: {
        text: hiddenText,
        selection: { start: hiddenCaret, end: hiddenCaret },
      },
    });
    expect(manager.cursor).toBe(200 - 62);
    jest.advanceTimersByTime(0);
    expect(input.setNativeProps).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);

    sendBackspace();
    expect(manager.cursor).toBe(200 - 63);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("keeps deleting through repeated resets during a long held backspace without a reset storm", () => {
    const totalChars = 300;
    const manager = createFakeManager("x".repeat(totalChars));
    const apiRef: { current: HarnessApi | null } = { current: null };

    function Harness() {
      apiRef.current = useEditorInput(
        manager as unknown as EditorStateManager,
      ) as unknown as HarnessApi;
      return null;
    }

    renderToStaticMarkup(React.createElement(Harness));

    let hiddenText = SENTINEL;
    let hiddenCaret = 80;
    const input: FakeTextInput = {
      setSelection: jest.fn((start: number) => {
        hiddenCaret = Math.max(0, Math.min(hiddenText.length, start));
      }),
      setNativeProps: jest.fn(
        (props: { text: string; selection: { start: number; end: number } }) => {
          // Model Android updateExtraData preserving the old caret's offset from the end.
          const offsetFromEnd = hiddenText.length - hiddenCaret;
          hiddenText = props.text;
          hiddenCaret = Math.max(0, hiddenText.length - offsetFromEnd);
        },
      ),
    };
    apiRef.current!.inputRef.current = input;
    const api = apiRef.current!;

    const sendBackspace = () => {
      const deleteAt = hiddenCaret - 1;
      hiddenText = hiddenText.slice(0, deleteAt) + hiddenText.slice(hiddenCaret);
      hiddenCaret -= 1;
      api.handleChange({
        nativeEvent: {
          text: hiddenText,
          selection: { start: hiddenCaret, end: hiddenCaret },
        },
      });
    };

    for (let i = 0; i < totalChars; i++) {
      sendBackspace();
      jest.advanceTimersByTime(0);
    }

    expect(manager.cursor).toBe(0);
    expect(manager.content).toBe("");
    expect(hiddenCaret).toBeGreaterThan(0);
    // One reset every ~61 deletions, not a forced reset on every key of the tail.
    expect(input.setNativeProps.mock.calls.length).toBeLessThanOrEqual(8);
  });

  test("ignores a delayed programmatic zero selection during held backspace near the sentinel wall", () => {
    const manager = createFakeManager("x".repeat(220) + "p-co" + "y".repeat(76));
    const apiRef: { current: HarnessApi | null } = { current: null };

    const rafCallbacks = new Map<number, FrameRequestCallback>();
    let rafId = 0;
    jest
      .spyOn(globalThis, "requestAnimationFrame")
      .mockImplementation((callback) => {
        const id = ++rafId;
        rafCallbacks.set(id, callback);
        return id;
      });
    jest
      .spyOn(globalThis, "cancelAnimationFrame")
      .mockImplementation((id) => {
        if (id !== null && id !== undefined) rafCallbacks.delete(id);
      });
    const flushRaf = () => {
      const callbacks = Array.from(rafCallbacks.entries());
      rafCallbacks.clear();
      for (const [, callback] of callbacks) callback(0);
    };

    function Harness() {
      apiRef.current = useEditorInput(
        manager as unknown as EditorStateManager,
      ) as unknown as HarnessApi;
      return null;
    }

    renderToStaticMarkup(React.createElement(Harness));

    let hiddenText = SENTINEL;
    let hiddenCaret = 80;
    let applyResets = false;
    const input: FakeTextInput = {
      setSelection: jest.fn((start: number) => {
        if (applyResets) {
          hiddenCaret = Math.max(0, Math.min(hiddenText.length, start));
        }
      }),
      setNativeProps: jest.fn(
        (props: { text: string; selection: { start: number; end: number } }) => {
          if (!applyResets) return;
          const offsetFromEnd = hiddenText.length - hiddenCaret;
          hiddenText = props.text;
          hiddenCaret = Math.max(0, hiddenText.length - offsetFromEnd);
        },
      ),
    };
    apiRef.current!.inputRef.current = input;
    const api = apiRef.current!;

    const sendBackspace = () => {
      const deleteAt = hiddenCaret - 1;
      hiddenText = hiddenText.slice(0, deleteAt) + hiddenText.slice(hiddenCaret);
      hiddenCaret -= 1;
      api.handleChange({
        nativeEvent: {
          text: hiddenText,
          selection: { start: hiddenCaret, end: hiddenCaret },
        },
      });
    };

    // Trigger the first held-backspace reset after 61 deletions.
    for (let i = 0; i < 61; i++) sendBackspace();
    jest.advanceTimersByTime(0);
    expect(input.setNativeProps).toHaveBeenCalledTimes(1);

    // Model Fabric mounting the reset after the reset RAF already ran: the RAF settles JS state
    // while Android is still editing the old sentinel buffer. Fifteen more held Backspaces drop
    // the old buffer's caret from 19 to 4 and move the document cursor to just after "p-co".
    flushRaf();
    for (let i = 0; i < 15; i++) sendBackspace();
    expect(manager.cursor).toBe(224);
    expect(manager.content.endsWith("p-co")).toBe(true);

    // Android's delayed text replacement emits a transient selection 0. If treated as a slide,
    // the cursor jumps four steps left and the rest of the deletion leaves exactly "p-co" behind.
    api.handleSelectionChange({
      nativeEvent: { selection: { start: 0, end: 0 } },
    });
    expect(manager.moveCursorHorizontal).not.toHaveBeenCalled();
    expect(manager.cursor).toBe(224);

    // Let the queued reset land and verify continuous deletion still removes everything.
    applyResets = true;
    jest.advanceTimersByTime(0);
    flushRaf();
    while (manager.cursor > 0) {
      sendBackspace();
      jest.advanceTimersByTime(0);
    }
    expect(manager.content).toBe("");
    expect(manager.cursor).toBe(0);
  });

  test("alternates reset buffer content when retrying an unapplied reset during held backspace", () => {
    const manager = createFakeManager("x".repeat(200));
    const apiRef: { current: HarnessApi | null } = { current: null };

    function Harness() {
      apiRef.current = useEditorInput(
        manager as unknown as EditorStateManager,
      ) as unknown as HarnessApi;
      return null;
    }

    renderToStaticMarkup(React.createElement(Harness));

    let hiddenText = SENTINEL;
    let hiddenCaret = 80;
    const input: FakeTextInput = {
      setSelection: jest.fn(),
      setNativeProps: jest.fn(),
    };
    apiRef.current!.inputRef.current = input;
    const api = apiRef.current!;

    const sendBackspace = () => {
      hiddenText = hiddenText.slice(0, hiddenCaret - 1) + hiddenText.slice(hiddenCaret);
      hiddenCaret -= 1;
      api.handleChange({
        nativeEvent: {
          text: hiddenText,
          selection: { start: hiddenCaret, end: hiddenCaret },
        },
      });
    };

    for (let i = 0; i < 61; i++) sendBackspace();
    jest.advanceTimersByTime(0);
    expect(input.setNativeProps).toHaveBeenCalledTimes(1);
    const firstRequested = input.setNativeProps.mock.calls[0][0].text as string;

    // The reset never mounts; held Backspace continues on the old sentinel and schedules retries.
    sendBackspace();
    jest.advanceTimersByTime(0);
    sendBackspace();
    jest.advanceTimersByTime(0);

    expect(manager.cursor).toBe(200 - 63);
    expect(input.setNativeProps).toHaveBeenCalledTimes(3);
    const secondRequested = input.setNativeProps.mock.calls[1][0].text as string;
    const thirdRequested = input.setNativeProps.mock.calls[2][0].text as string;
    expect(secondRequested).not.toBe(firstRequested);
    expect(secondRequested).toHaveLength(firstRequested.length);
    expect(secondRequested[0]).toBe(firstRequested[0]);
    expect(thirdRequested).toBe(firstRequested);
  });

  test("aligns Android pre-replace selection so wall-slide resets still land at center", () => {
    const manager = createFakeManager("x".repeat(200));
    const apiRef: { current: HarnessApi | null } = { current: null };

    function Harness() {
      apiRef.current = useEditorInput(
        manager as unknown as EditorStateManager,
      ) as unknown as HarnessApi;
      return null;
    }

    renderToStaticMarkup(React.createElement(Harness));

    const input: FakeTextInput = {
      setSelection: jest.fn(),
      setNativeProps: jest.fn(),
    };
    apiRef.current!.inputRef.current = input;
    const api = apiRef.current!;

    // Simulate a cursor slide close to the left wall; this arms a reset with preSel = 15 in a
    // 160-char buffer. Android preserves offset-from-end across text replacement, so without
    // aligning the pre-replace selection it would land at 15 again instead of at the center 80.
    api.handleSelectionChange({
      nativeEvent: { selection: { start: 15, end: 15 } },
    });

    expect(input.setSelection).toHaveBeenCalledWith(80, 80);
    expect(input.setNativeProps).toHaveBeenCalledWith({
      text: expect.any(String),
      selection: { start: 80, end: 80 },
    });
  });
});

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

    // Let the deferred reset dispatch to the native input.
    jest.advanceTimersByTime(0);
    expect(input.setSelection).toHaveBeenCalledWith(99, 99);
    expect(input.setNativeProps).toHaveBeenCalledWith({
      text: expect.any(String),
      selection: { start: 80, end: 80 },
    });

    // Native applies the reset (160 chars) at the end, then another held Backspace arrives
    // before the RAF settles the caret at 80. Its text is SENTINEL_B with one char removed.
    const resetSentinel = input.setNativeProps.mock.calls.at(-1)![0]
      .text as string;
    expect(resetSentinel).toHaveLength(160);
    hiddenText = resetSentinel.slice(0, 159);
    hiddenCaret = 159;
    api.handleChange({
      nativeEvent: {
        text: hiddenText,
        selection: { start: hiddenCaret, end: hiddenCaret },
      },
    });
    expect(manager.cursor).toBe(200 - 62);

    // A delayed selection echo from the reset's pre-move setSelection(99) arrives now.
    // Before the fix this was treated as a 60-char cursor slide and skipped 60 characters.
    api.handleSelectionChange({
      nativeEvent: { selection: { start: 99, end: 99 } },
    });

    // Also ignore the stale end-of-buffer selection from the reset text commit.
    api.handleSelectionChange({
      nativeEvent: { selection: { start: 160, end: 160 } },
    });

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
});

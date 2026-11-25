import { useRef, useEffect, useCallback } from "react";
import { Keyboard } from "react-native";
import type {
  TextInput,
  NativeSyntheticEvent,
  TextInputKeyPressEventData,
  TextInputSelectionChangeEventData,
  KeyboardEvent,
} from "react-native";
import type { EditorStateManager } from "./EditorStateManager";

// We use 100-character invisible buffers. 
// We strictly avoid \u200D (ZWJ) and \u200E (LRM) because Android keyboards group 
// them into grapheme clusters, causing a single backspace to chunk-delete 4 chars at once!
// \u200B (Zero Width Space) and \u200C (Zero Width Non-Joiner) are completely safe.
const REPEATER_A = "\u200B\u200C";
const REPEATER_B = "\u200C\u200B";
const SENTINEL_A = REPEATER_A.repeat(50); // 100 chars
const SENTINEL_B = REPEATER_B.repeat(50); // 100 chars

export const SENTINEL = SENTINEL_A;

function getSentinelType(str: string): 'A' | 'B' | null {
  if (str.length === 0) return null;
  const first = str.charCodeAt(0);
  if (first === 0x200b) return 'A';
  if (first === 0x200c) return 'B';
  return null;
}

function getSentinelLength(str: string): number {
  let count = 0;
  while (count < str.length && (str.charCodeAt(count) === 0x200b || str.charCodeAt(count) === 0x200c)) {
    count++;
  }
  return count;
}

const SENTINEL_CHAR_REGEX = /[\u200B\u200C]+/g;

function stripSentinelArtifacts(str: string): string {
  if (!str.includes("\u200B") && !str.includes("\u200C")) return str;
  return str.replace(SENTINEL_CHAR_REGEX, "");
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

export interface InputDiffResult {
  backspaceCount: number;
  insertText: string;
  forceReset: boolean;
}

/**
 * Pure diff between the previous OS TextInput string and the new string,
 * safe against sentinel characters and mid-buffer caret placement (e.g. spacebar slide).
 */
export function computeSentinelDiff(
  prevStr: string,
  text: string,
  prevCaretOffset: number = prevStr.length,
): InputDiffResult {
  if (text === "") {
    return { backspaceCount: 1, insertText: "", forceReset: true };
  }

  const prevSentinelLen = getSentinelLength(prevStr);

  // Pure suffix deletion when caret was at the end of prevStr
  if (
    prevCaretOffset >= prevStr.length &&
    prevStr.startsWith(text) &&
    text.length < prevStr.length
  ) {
    if (prevStr.length > 180) {
      return { backspaceCount: 1, insertText: "", forceReset: true };
    }
    const nonSentinelDeleted = Math.max(0, prevStr.length - Math.max(text.length, prevSentinelLen));
    const sentinelDeleted = text.length < prevSentinelLen ? 1 : 0;
    const deletedCount = Math.max(1, nonSentinelDeleted + sentinelDeleted);
    return {
      backspaceCount: deletedCount,
      insertText: "",
      forceReset: text.length < 50,
    };
  }

  const minLen = Math.min(prevStr.length, text.length);
  let commonPrefix = 0;
  while (commonPrefix < minLen && prevStr[commonPrefix] === text[commonPrefix]) {
    commonPrefix++;
  }
  if (commonPrefix > 0 && isHighSurrogate(prevStr.charCodeAt(commonPrefix - 1))) {
    commonPrefix--;
  }

  if (prevStr.length > 180 && commonPrefix < prevSentinelLen) {
    const textSentLen = getSentinelLength(text);
    return {
      backspaceCount: textSentLen > 0 && textSentLen < prevSentinelLen ? 1 : 0,
      insertText: stripSentinelArtifacts(text),
      forceReset: true,
    };
  }

  const maxSuffix = minLen - commonPrefix;
  let commonSuffix = 0;
  while (
    commonSuffix < maxSuffix &&
    prevStr[prevStr.length - 1 - commonSuffix] === text[text.length - 1 - commonSuffix]
  ) {
    commonSuffix++;
  }
  if (commonSuffix > 0) {
    const pIdx = prevStr.length - commonSuffix;
    if (
      isLowSurrogate(prevStr.charCodeAt(pIdx)) &&
      pIdx - 1 >= commonPrefix &&
      isHighSurrogate(prevStr.charCodeAt(pIdx - 1))
    ) {
      commonSuffix--;
    }
  }

  const deletedSlice = prevStr.slice(commonPrefix, prevStr.length - commonSuffix);
  const insertedSlice = text.slice(commonPrefix, text.length - commonSuffix);

  const insertText = stripSentinelArtifacts(insertedSlice);
  const deletedNonSent = stripSentinelArtifacts(deletedSlice).length;
  const deletedHasSent = deletedSlice.length > deletedNonSent;
  const backspaceCount = deletedNonSent + (deletedHasSent && deletedNonSent === 0 ? 1 : 0);

  const forceReset =
    commonPrefix < prevSentinelLen ||
    commonSuffix > 0 ||
    prevCaretOffset < prevStr.length ||
    text.length > 180;

  return { backspaceCount, insertText, forceReset };
}

export function useEditorInput(stateManager: EditorStateManager) {
  const inputRef = useRef<TextInput | null>(null);
  const focusTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  
  // We alternate between two distinct long invisible strings
  const sentinelRef = useRef<string>(SENTINEL_A);
  const lastTextRef = useRef<string>(SENTINEL_A);
  const nativeTextRef = useRef<string>(SENTINEL_A); // Tracks the true OS buffer
  const lastSelectionRef = useRef<number>(SENTINEL_A.length);
  const pendingResetTargetRef = useRef<number | null>(null);
  const suppressSelectionUntilRef = useRef<number>(0);
  
  const isKeyboardVisible = useRef(false);

  useEffect(() => {
    return () => {
      if (focusTimeoutRef.current) {
        clearTimeout(focusTimeoutRef.current);
        focusTimeoutRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const sub1 = Keyboard.addListener("keyboardDidShow", (e: KeyboardEvent) => {
      isKeyboardVisible.current = true;
      stateManager.isKeyboardVisible = true;
      stateManager.keyboardHeight = e.endCoordinates.height;
      stateManager.scrollToCursor(true);
      stateManager.invalidate();
    });
    const sub2 = Keyboard.addListener("keyboardDidHide", () => {
      isKeyboardVisible.current = false;
      stateManager.isKeyboardVisible = false;
      stateManager.keyboardHeight = 0;
      // maxScrollY just shrank: pull the scroll offset back inside the new bounds.
      // scrollTo() clamps and calls invalidate() itself.
      stateManager.scrollTo(stateManager.scrollOffset.y);
    });
    return () => {
      sub1.remove();
      sub2.remove();
    };
  }, [stateManager]);

  // DO NOT REMOVE THIS useCallback:
  // clearInput requires a strictly stable reference identity because it is synchronized with the
  // external imperative EditorStateManager via useEffect below. Without useCallback, every render pass
  // causes the effect cleanup to execute, unbinding setClearOSBuffer(undefined) and rebinding,
  // causing lifecycle churn and breaking external buffer clearance during fast typing or menu actions.
  const clearInput = useCallback(() => {
    // Flip relative to the last text the OS REPORTED (not our own last request), so two
    // resets in a row can never collapse onto a sentinel the OS is still showing.
    sentinelRef.current = getSentinelType(nativeTextRef.current) === 'A' ? SENTINEL_B : SENTINEL_A;
    lastTextRef.current = sentinelRef.current;
    
    // Attempt to clear the native OS buffer
    // On some Android keyboards, this is asynchronously ignored if the user is typing fast
    // or if the input isn't fully controlled.
    const len = sentinelRef.current.length;
    lastSelectionRef.current = len;
    pendingResetTargetRef.current = len;
    suppressSelectionUntilRef.current = Date.now() + 80;
    inputRef.current?.setNativeProps({
      text: sentinelRef.current,
      selection: { start: len, end: len },
    });
  }, []);

  useEffect(() => {
    stateManager.setClearOSBuffer(clearInput);
    return () => {
      if (stateManager.clearOSBuffer === clearInput) {
        stateManager.setClearOSBuffer(undefined);
      }
    };
  }, [stateManager, clearInput]);

  const handleTextChange = (text: string) => {
    if (text === "") {
      // OS respected clear and then user backspaced the sentinel
      stateManager.backspace(1);
      clearInput();
      return;
    }

    let prevStr = lastTextRef.current;

    // If the OS ignored our clearInput() asynchronously, it will still use the old sentinel
    const textSentinel = getSentinelType(text);
    const prevSentinel = getSentinelType(prevStr);
    if (textSentinel && prevSentinel && textSentinel !== prevSentinel) {
      prevStr = nativeTextRef.current;
    }

    const { backspaceCount, insertText, forceReset } = computeSentinelDiff(
      prevStr,
      text,
      lastSelectionRef.current,
    );

    if (backspaceCount > 0 && insertText.length > 0) {
      stateManager.replaceBeforeCursor(backspaceCount, insertText);
    } else if (backspaceCount > 0) {
      stateManager.backspace(backspaceCount);
    } else if (insertText.length > 0) {
      stateManager.insertAtCursor(insertText);
    }

    lastTextRef.current = text;
    nativeTextRef.current = text;
    lastSelectionRef.current = text.length;

    if (forceReset) {
      clearInput();
    }
  };

  const handleKeyPress = (e: NativeSyntheticEvent<TextInputKeyPressEventData>) => {
      const { key } = e.nativeEvent;
      const normSel = stateManager.getNormalizedSelection();

      switch (key) {
        case "ArrowLeft":
          if (normSel) {
            stateManager.setCursor(normSel.startLine, normSel.startColumn);
            clearInput();
            stateManager.scrollToCursor();
            stateManager.invalidate();
          } else {
            stateManager.moveCursorLeft();
          }
          break;
        case "ArrowRight":
          if (normSel) {
            stateManager.setCursor(normSel.endLine, normSel.endColumn);
            clearInput();
            stateManager.scrollToCursor();
            stateManager.invalidate();
          } else {
            stateManager.moveCursorRight();
          }
          break;
        case "ArrowUp":
          if (normSel) {
            stateManager.clearSelection();
          }
          stateManager.moveCursorUp();
          break;
        case "ArrowDown":
          if (normSel) {
            stateManager.clearSelection();
          }
          stateManager.moveCursorDown();
          break;
        case "Tab":
          stateManager.indent();
          break;
      }
    };

  const handleSelectionChange = (
    e: NativeSyntheticEvent<TextInputSelectionChangeEventData>,
  ) => {
    const { start, end } = e.nativeEvent.selection;
    if (start !== end) return;

    const now = Date.now();
    if (pendingResetTargetRef.current !== null) {
      if (start === pendingResetTargetRef.current) {
        pendingResetTargetRef.current = null;
        suppressSelectionUntilRef.current = 0;
        lastSelectionRef.current = start;
        return;
      }
      if (now < suppressSelectionUntilRef.current) {
        return;
      }
      pendingResetTargetRef.current = null;
    }

    const maxKnownLen = Math.max(nativeTextRef.current.length, lastTextRef.current.length);
    if (start > maxKnownLen) return;

    const prev = lastSelectionRef.current;
    if (start === prev) return;

    const delta = start - prev;

    // Ignore OS focus/buffer resets (e.g. jump to 0 or huge non-slide jump)
    if ((start === 0 && prev > 20) || Math.abs(delta) > 40) {
      clearInput();
      return;
    }

    lastSelectionRef.current = start;
    stateManager.moveCursorHorizontal(delta, true);

    // Re-arm sentinel if the user swiped near the left edge
    if (start < 20) {
      clearInput();
    }
  };

  const focus = useCallback(() => {
    const input = inputRef.current;
    if (input) {
      if (input.isFocused() && !isKeyboardVisible.current) {
        input.blur();
        if (focusTimeoutRef.current) clearTimeout(focusTimeoutRef.current);
        focusTimeoutRef.current = setTimeout(() => {
          input.focus();
          focusTimeoutRef.current = null;
        }, 10);
      } else {
        input.focus();
      }
      clearInput();
    }
  }, [clearInput]);

  return { inputRef, handleTextChange, handleKeyPress, handleSelectionChange, focus };
}
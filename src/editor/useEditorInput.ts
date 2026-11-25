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

const SENTINEL_RUN_REGEX = /(?:\u200B\u200C|\u200C\u200B)+|\u200B+/g;

function stripSentinelArtifacts(str: string): string {
  if (!str.includes("\u200B")) return str;
  return str.replace(SENTINEL_RUN_REGEX, "");
}

export function useEditorInput(stateManager: EditorStateManager) {
  const inputRef = useRef<TextInput | null>(null);
  const focusTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  
  // We alternate between two distinct long invisible strings
  const sentinelRef = useRef<string>(SENTINEL_A);
  const lastTextRef = useRef<string>(SENTINEL_A);
  const nativeTextRef = useRef<string>(SENTINEL_A); // Tracks the true OS buffer
  const lastSelectionRef = useRef<number>(SENTINEL_A.length);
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

      const prevSentinelLen = getSentinelLength(prevStr);

      // Pure deletion: new text is a prefix of the previous text
      if (prevStr.startsWith(text) && text.length < prevStr.length) {
        // Guard against stale multi-KB nativeTextRef after a large OS keyboard paste
        if (prevStr.length > 180) {
          stateManager.backspace(1);
          clearInput();
          return;
        }
        // Never count invisible sentinel chars as multiple document deletions:
        // Android IMEs can chunk-delete 20-100 zero-width chars on a single backspace.
        const nonSentinelDeleted = Math.max(0, prevStr.length - Math.max(text.length, prevSentinelLen));
        const sentinelDeleted = text.length < prevSentinelLen ? 1 : 0;
        const deletedCount = Math.max(1, nonSentinelDeleted + sentinelDeleted);

        stateManager.backspace(deletedCount);
        lastTextRef.current = text;
        nativeTextRef.current = text;
        lastSelectionRef.current = text.length;
        // Re-arm sentinel when it drops below 50 chars to avoid running out
        if (text.length < 50) {
          clearInput();
        }
        return;
      }

      const minLen = Math.min(prevStr.length, text.length);

      // Fast-path skip over intact sentinel prefix when both strings share the same sentinel
      let commonLen =
        textSentinel && textSentinel === prevSentinel && minLen >= prevSentinelLen
          ? prevSentinelLen
          : 0;

      while (commonLen < minLen && prevStr[commonLen] === text[commonLen]) {
        commonLen++;
      }
      // Never split a surrogate pair: if the common prefix ends on a high surrogate the two texts
      // differ only in the low surrogate (e.g. the keyboard swaps one emoji for another).
      if (commonLen > 0) {
        const lastCommon = prevStr.charCodeAt(commonLen - 1);
        if (lastCommon >= 0xd800 && lastCommon <= 0xdbff) commonLen--;
      }

      let diffStr = "";
      let backspaceCount = 0;
      let forceReset = false;

      if (commonLen < prevSentinelLen) {
        const textSentLen = getSentinelLength(text);
        const nonSentinelTail = prevStr.length > 180 ? 0 : Math.max(0, prevStr.length - prevSentinelLen);
        if (textSentLen > 0) {
          // Never count invisible sentinel characters toward backspaceCount
          backspaceCount = nonSentinelTail + (textSentLen < prevSentinelLen ? 1 : 0);
          diffStr = stripSentinelArtifacts(text.substring(textSentLen));
        } else {
          // Cursor jumped before sentinel (e.g. index 0); strip sentinel suffix cleanly
          backspaceCount = nonSentinelTail;
          diffStr = stripSentinelArtifacts(text);
        }
        forceReset = true;
      } else {
        backspaceCount = prevStr.length - commonLen;
        diffStr = stripSentinelArtifacts(text.substring(commonLen));
        if (text.length > 180) {
          forceReset = true;
        }
      }

      // Apply the diff to our engine atomically
      if (backspaceCount > 0 && diffStr.length > 0) {
        stateManager.replaceBeforeCursor(backspaceCount, diffStr);
      } else if (backspaceCount > 0) {
        stateManager.backspace(backspaceCount);
      } else if (diffStr.length > 0) {
        stateManager.insertAtCursor(diffStr);
      }

      // Sync refs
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
            stateManager.scrollToCursor();
            stateManager.invalidate();
          } else {
            stateManager.moveCursorLeft();
          }
          break;
        case "ArrowRight":
          if (normSel) {
            stateManager.setCursor(normSel.endLine, normSel.endColumn);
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
    if (Date.now() < suppressSelectionUntilRef.current) {
      lastSelectionRef.current = start;
      return;
    }

    const prev = lastSelectionRef.current;
    if (start === prev) return;

    const delta = start - prev;
    lastSelectionRef.current = start;

    // Ignore large jumps caused by OS buffer resets or focus restoration
    if (Math.abs(delta) > 20) {
      clearInput();
      return;
    }

    if (delta < 0) {
      for (let i = 0; i < -delta; i++) {
        stateManager.moveCursorLeft(true);
      }
    } else {
      for (let i = 0; i < delta; i++) {
        stateManager.moveCursorRight(true);
      }
    }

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
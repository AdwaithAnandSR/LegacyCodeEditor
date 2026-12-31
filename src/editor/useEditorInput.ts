import { useRef, useEffect, useCallback } from "react";
import { Platform } from "react-native";
import type {
  TextInputChangeEvent,
  TextInputInstance,
  TextInputKeyPressEvent,
  TextInputSelectionChangeEvent,
} from "react-native";
import { KeyboardController, useKeyboardHandler } from "react-native-keyboard-controller";
import { runOnJS } from "react-native-reanimated";
import type { EditorStateManager } from "./EditorStateManager";

// We use 160-character invisible buffers with the caret resting in the center (offset 80),
// giving 80 characters of immediate bidirectional spacebar-slide headroom left AND right.
// We strictly avoid \u200D (ZWJ) and \u200E (LRM) because Android keyboards group
// them into grapheme clusters, causing a single backspace to chunk-delete 4 chars at once!
// \u200B (Zero Width Space) and \u200C (Zero Width Non-Joiner) are completely safe.
const REPEATER_A = "\u200B\u200C";
const REPEATER_B = "\u200C\u200B";
const SENTINEL_HALF_REPEATS = 40;
const SENTINEL_CENTER = SENTINEL_HALF_REPEATS * 2; // 80 chars left, 80 chars right
const SENTINEL_A = REPEATER_A.repeat(SENTINEL_HALF_REPEATS * 2); // 160 chars
const SENTINEL_B = REPEATER_B.repeat(SENTINEL_HALF_REPEATS * 2); // 160 chars
// Alternate variants of each sentinel type, differing only in the final invisible char.
// Fabric can drop a text update if a newer native event arrives first; retrying with the exact
// same sentinel string is a no-op in the shadow tree and never reaches Android again. Alternating
// variants forces a fresh state update while keeping the sentinel type distinguishable from the
// OS buffer currently being edited.
const SENTINEL_A_ALT = SENTINEL_A.slice(0, -1) + "\u200B";
const SENTINEL_B_ALT = SENTINEL_B.slice(0, -1) + "\u200C";
const BUFFER_MAX_LEN = 240;
const REARM_EDGE_MARGIN = 15;

export const SENTINEL = SENTINEL_A;
export const SENTINEL_INITIAL_SELECTION = SENTINEL_CENTER;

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

/** Count logical caret steps between two UTF-16 offsets (surrogate pairs count as 1). */
function countSlideSteps(buf: string, from: number, to: number): number {
  const a = Math.max(0, Math.min(from, to));
  const b = Math.min(buf.length, Math.max(from, to));
  let steps = 0;
  let i = a;
  while (i < b) {
    if (
      i + 1 < b &&
      isHighSurrogate(buf.charCodeAt(i)) &&
      isLowSurrogate(buf.charCodeAt(i + 1))
    ) {
      i += 2;
    } else {
      i += 1;
    }
    steps++;
  }
  return to < from ? -steps : steps;
}

const MULTI_UNIT_INPUT_REGEX = /[\uD800-\uDFFF\u200D]/;

export interface InputDiffResult {
  backspaceCount: number;
  insertText: string;
  forceReset: boolean;
  nextCaret: number;
}

const LOW_HEADROOM_THRESHOLD = 20;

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
    return { backspaceCount: 1, insertText: "", forceReset: true, nextCaret: 0 };
  }

  const prevSentinelLen = getSentinelLength(prevStr);

  // Pure suffix deletion when caret was at the end of prevStr
  if (
    prevCaretOffset >= prevStr.length &&
    prevStr.startsWith(text) &&
    text.length < prevStr.length
  ) {
    if (prevStr.length > BUFFER_MAX_LEN) {
      return { backspaceCount: 1, insertText: "", forceReset: true, nextCaret: text.length };
    }
    const nonSentinelDeleted = Math.max(0, prevStr.length - Math.max(text.length, prevSentinelLen));
    const sentinelDeleted = text.length < prevSentinelLen ? 1 : 0;
    const deletedCount = Math.max(1, nonSentinelDeleted + sentinelDeleted);
    return {
      backspaceCount: deletedCount,
      insertText: "",
      forceReset: text.length < LOW_HEADROOM_THRESHOLD,
      nextCaret: text.length,
    };
  }

  const minLen = Math.min(prevStr.length, text.length);

  // Anchor unchanged trailing suffix relative to prevCaretOffset first so periodic sentinel
  // chars (\u200B\u200C) before vs after the caret cannot shift commonPrefix by +1 on alternating deletes.
  const tailLen = Math.max(0, prevStr.length - prevCaretOffset);
  let lockedSuffix = 0;
  if (tailLen > 0 && text.length >= tailLen) {
    let matches = true;
    for (let k = 0; k < tailLen; k++) {
      if (prevStr[prevStr.length - 1 - k] !== text[text.length - 1 - k]) {
        matches = false;
        break;
      }
    }
    if (matches) {
      lockedSuffix = tailLen;
      const pIdx = prevStr.length - lockedSuffix;
      if (
        pIdx > 0 &&
        isLowSurrogate(prevStr.charCodeAt(pIdx)) &&
        isHighSurrogate(prevStr.charCodeAt(pIdx - 1))
      ) {
        lockedSuffix--;
      }
    }
  }

  const maxPrefix = Math.max(0, minLen - lockedSuffix);
  let commonPrefix = 0;
  while (commonPrefix < maxPrefix && prevStr[commonPrefix] === text[commonPrefix]) {
    commonPrefix++;
  }
  if (commonPrefix > 0 && isHighSurrogate(prevStr.charCodeAt(commonPrefix - 1))) {
    commonPrefix--;
  }

  if (prevStr.length > BUFFER_MAX_LEN && commonPrefix < prevSentinelLen) {
    const textSentLen = getSentinelLength(text);
    return {
      backspaceCount: textSentLen > 0 && textSentLen < prevSentinelLen ? 1 : 0,
      insertText: stripSentinelArtifacts(text),
      forceReset: true,
      nextCaret: text.length,
    };
  }

  const maxSuffix = minLen - commonPrefix;
  let commonSuffix = Math.min(lockedSuffix, maxSuffix);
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
  const nextCaret = Math.max(0, text.length - commonSuffix);
  const rightHeadroom = Math.max(0, text.length - nextCaret);
  const commonSuffixHasUserText =
    commonSuffix > 0 &&
    stripSentinelArtifacts(text.slice(text.length - commonSuffix)).length > 0;

  // Keep rapid typing and bidirectional spacebar sliding uninterrupted while plenty of headroom
  // remains on both sides and only invisible sentinel chars sit to the right of the caret.
  const forceReset =
    nextCaret < LOW_HEADROOM_THRESHOLD ||
    rightHeadroom < LOW_HEADROOM_THRESHOLD ||
    text.length > BUFFER_MAX_LEN ||
    prevStr.length > BUFFER_MAX_LEN ||
    MULTI_UNIT_INPUT_REGEX.test(insertText) ||
    (commonSuffixHasUserText && (insertText.length > 0 || deletedNonSent > 0));

  return { backspaceCount, insertText, forceReset, nextCaret };
}

interface PendingReset {
  text: string;
  target: number;
  startedAt: number;
  preResetSelection: number;
  preResetTextLen: number;
  dispatched: boolean;
  allowLocalSlide: boolean;
  slidAfterReset: boolean;
  seq: number;
}

interface RecentReset {
  settledAt: number;
  fromSelection: number;
  target: number;
}

interface SentinelBufferSnapshot {
  text: string;
  caret: number;
}

interface SelectionEcho {
  position: number;
  expiresAt: number;
}

// Programmatic reset commands (setSelection to buffer end, text replacement preserving offset from
// end, and RAF setSelection to center) emit selection events that can be delivered to JS after the
// reset has already been settled or superseded by a held-backspace text event. Remember those
// positions briefly and never treat them as user cursor movement.
const RESET_ECHO_TTL_MS = 500;

export function useEditorInput(stateManager: EditorStateManager) {
  const inputRef = useRef<TextInputInstance | null>(null);
  const focusTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resetRafRef = useRef<number | null>(null);
  const backspaceFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Alternate between two distinct long invisible strings so we can detect unapplied resets.
  const sentinelRef = useRef<string>(SENTINEL_A);
  const lastRequestedResetTextRef = useRef<string>(SENTINEL_A);
  const nativeTextRef = useRef<string>(SENTINEL_A);
  const lastSelectionRef = useRef<number>(SENTINEL_CENTER);
  const pendingResetRef = useRef<PendingReset | null>(null);
  const recentResetRef = useRef<RecentReset | null>(null);
  const previousSentinelBufferRef = useRef<SentinelBufferSnapshot | null>(null);
  const selectionEchoesRef = useRef<SelectionEcho[]>([]);
  const resetSeqRef = useRef<number>(0);
  const textChangeSeqRef = useRef<number>(0);
  const selectionChangeSeqRef = useRef<number>(0);
  const pendingFallbackBackspacesRef = useRef<number>(0);

  const isKeyboardVisible = useRef(false);

  const cancelResetTimers = useCallback(() => {
    if (resetTimerRef.current) {
      clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
    if (resetRafRef.current !== null) {
      cancelAnimationFrame(resetRafRef.current);
      resetRafRef.current = null;
    }
  }, []);

  const rememberResetSelectionEchoes = useCallback((reset: PendingReset) => {
    const now = Date.now();
    const expiresAt = now + RESET_ECHO_TTL_MS;
    const { preResetTextLen: preLen, preResetSelection: preSel } = reset;
    const preservedOffsetSelection = reset.text.length - Math.max(0, preLen - preSel);
    const positions = [
      0,
      reset.target,
      reset.text.length,
      preLen,
      preSel,
      preservedOffsetSelection,
    ];

    const echoes = selectionEchoesRef.current;
    let write = 0;
    for (let i = 0; i < echoes.length; i++) {
      if (echoes[i].expiresAt > now) {
        echoes[write++] = echoes[i];
      }
    }
    echoes.length = write;

    for (const position of positions) {
      if (!Number.isFinite(position) || position < 0) continue;
      let found = false;
      for (let i = 0; i < echoes.length; i++) {
        if (echoes[i].position === position) {
          echoes[i].expiresAt = expiresAt;
          found = true;
          break;
        }
      }
      if (!found) {
        echoes.push({ position, expiresAt });
      }
    }
  }, []);

  const isResetSelectionEcho = useCallback((position: number) => {
    const now = Date.now();
    const echoes = selectionEchoesRef.current;
    let write = 0;
    let matched = false;
    for (let i = 0; i < echoes.length; i++) {
      const echo = echoes[i];
      if (echo.expiresAt <= now) continue;
      if (echo.position === position) matched = true;
      echoes[write++] = echo;
    }
    echoes.length = write;
    return matched;
  }, []);

  const clearResetZeroSelectionEcho = useCallback(() => {
    const echoes = selectionEchoesRef.current;
    let write = 0;
    for (let i = 0; i < echoes.length; i++) {
      if (echoes[i].position !== 0) {
        echoes[write++] = echoes[i];
      }
    }
    echoes.length = write;
  }, []);

  const settleReset = useCallback(
    (reset: PendingReset, nextSelection?: number) => {
      cancelResetTimers();
      nativeTextRef.current = reset.text;
      if (nextSelection !== undefined) {
        lastSelectionRef.current = nextSelection;
      }
      rememberResetSelectionEchoes(reset);
      recentResetRef.current = {
        settledAt: Date.now(),
        fromSelection: reset.preResetSelection,
        target: reset.target,
      };
      pendingResetRef.current = null;
    },
    [cancelResetTimers, rememberResetSelectionEchoes],
  );

  useEffect(() => {
    inputRef.current?.setSelection?.(SENTINEL_CENTER, SENTINEL_CENTER);
    return () => {
      if (focusTimeoutRef.current) {
        clearTimeout(focusTimeoutRef.current);
        focusTimeoutRef.current = null;
      }
      cancelResetTimers();
      if (backspaceFallbackTimerRef.current) {
        clearTimeout(backspaceFallbackTimerRef.current);
        backspaceFallbackTimerRef.current = null;
      }
    };
  }, [cancelResetTimers]);

  const handleKeyboardShow = useCallback(
    (height: number) => {
      const wasVisible = isKeyboardVisible.current;
      isKeyboardVisible.current = true;
      stateManager.setKeyboardMetrics(true, height);
      // On first open, center if the cursor is outside the safe viewport; later
      // height updates only scroll when the cursor leaves the safe area.
      stateManager.scrollToCursor(!wasVisible);
      stateManager.invalidate();
    },
    [stateManager],
  );

  const handleKeyboardHide = () => {
    isKeyboardVisible.current = false;
    stateManager.setKeyboardMetrics(false);
    // maxScrollY just shrank: pull the scroll offset back inside the new bounds.
    // scrollTo() clamps and calls invalidate() itself.
    stateManager.scrollTo(stateManager.scrollOffset.y);
  };

  useKeyboardHandler(
    {
      onStart: (e) => {
        "worklet";
        if (e.progress === 1 && e.height > 0) {
          runOnJS(handleKeyboardShow)(e.height);
        }
      },
      onEnd: (e) => {
        "worklet";
        if (e.progress === 1 && e.height > 0) {
          runOnJS(handleKeyboardShow)(e.height);
        } else {
          runOnJS(handleKeyboardHide)();
        }
      },
    },
    [handleKeyboardShow, handleKeyboardHide],
  );

  useEffect(() => {
    // A screen can mount while the keyboard is already open (for example after
    // switching documents). Adopt the current controller state immediately.
    if (KeyboardController.isVisible()) {
      const { height } = KeyboardController.state();
      if (height > 0) handleKeyboardShow(height);
    }
  }, [handleKeyboardShow]);

  const dispatchNativeReset = useCallback(
    (reset: PendingReset) => {
      if (pendingResetRef.current?.seq !== reset.seq) return;
      const input = inputRef.current;
      if (!input) return;

      reset.dispatched = true;
      const target = reset.target;
      const preLen = nativeTextRef.current.length;
      const preSel = lastSelectionRef.current;
      reset.preResetSelection = preSel;
      reset.preResetTextLen = preLen;
      reset.allowLocalSlide =
        reset.allowLocalSlide ||
        (preLen === reset.text.length && Math.abs(preSel - target) <= 5);
      rememberResetSelectionEchoes(reset);

      // Keep a snapshot of the previous buffer so an edit racing ahead of Fabric's mount
      // still diffs against the buffer the OS actually modified.
      previousSentinelBufferRef.current = {
        text: nativeTextRef.current,
        caret: preSel,
      };

      if (Platform.OS === "ios") {
        // Move caret to the end so _setAttributedString computes offsetFromEnd === 0 cleanly
        // before applying `selection: { start: target, end: target }`.
        if (preLen > 0 && preSel < preLen) {
          input.setSelection?.(preLen, preLen);
        }
      } else {
        // Android updateExtraData preserves the old caret's distance from the end when replacing
        // text. Backspace/typing resets already have an 80-char right tail, so skip the pre-move
        // there: moving to the end made the next held Backspace delete from the buffer tail
        // before the RAF could re-center, eventually stranding the hidden caret at 0. For resets
        // triggered by a cursor slide, align the pre-replace selection so the preserved offset
        // still lands on `target` immediately when the new text mounts.
        const alignedPreSelection = Math.max(0, preLen - (reset.text.length - target));
        if (preSel !== alignedPreSelection) {
          input.setSelection?.(alignedPreSelection, alignedPreSelection);
        }
      }

      input.setNativeProps({
        text: reset.text,
        selection: { start: target, end: target },
      });
      lastRequestedResetTextRef.current = reset.text;

      if (Platform.OS === "ios") {
        // On iOS Fabric, setNativeProps + setSelection suppress delegate callbacks
        // (_comingFromJS = YES, notifyDelegate = NO), so update JS mirror state now
        // and confirm final selection on the next frame if no user input intervened.
        settleReset(reset, target);

        const tcSeq = textChangeSeqRef.current;
        const scSeq = selectionChangeSeqRef.current;
        resetRafRef.current = requestAnimationFrame(() => {
          resetRafRef.current = null;
          if (
            resetSeqRef.current === reset.seq &&
            textChangeSeqRef.current === tcSeq &&
            selectionChangeSeqRef.current === scSeq
          ) {
            inputRef.current?.setSelection?.(target, target);
          }
        });
        return;
      }

      if (resetRafRef.current !== null) {
        cancelAnimationFrame(resetRafRef.current);
      }
      resetRafRef.current = requestAnimationFrame(() => {
        resetRafRef.current = null;
        const active = pendingResetRef.current;
        if (!active || active.seq !== reset.seq) return;

        // Guarantee caret sits at `target` once the Fabric text commit has mounted, and
        // settle JS state even when ReactTextSelectionWatcher suppresses duplicate events.
        inputRef.current?.setSelection?.(target, target);
        settleReset(active, target);
      });
    },
    [rememberResetSelectionEchoes, settleReset],
  );

  // DO NOT REMOVE THIS useCallback:
  // clearInput requires a strictly stable reference identity because it is synchronized with the
  // external imperative EditorStateManager via useEffect below. Without useCallback, every render pass
  // causes the effect cleanup to execute, unbinding setClearOSBuffer(undefined) and rebinding,
  // causing lifecycle churn and breaking external buffer clearance during fast typing or menu actions.
  const clearInput = useCallback(
    (deferNativeReset = false, allowLocalSlide = false) => {
      // Flip relative to the last text the OS REPORTED so old edits remain distinguishable from
      // the reset buffer. If the previous reset was already requested with that same sentinel
      // string, alternate to its variant to guarantee a fresh Fabric state update instead of a
      // no-op retry that can strand held Backspace at the old buffer's left wall.
      const reportedType = getSentinelType(nativeTextRef.current);
      const baseSentinel = reportedType === "A" ? SENTINEL_B : SENTINEL_A;
      const altSentinel = reportedType === "A" ? SENTINEL_B_ALT : SENTINEL_A_ALT;
      const lastRequested = lastRequestedResetTextRef.current;
      const nextSentinel =
        lastRequested === baseSentinel ? altSentinel : baseSentinel;
      sentinelRef.current = nextSentinel;

      cancelResetTimers();

      const target = SENTINEL_CENTER;
      const preLen = nativeTextRef.current.length;
      const preSel = lastSelectionRef.current;
      const seq = ++resetSeqRef.current;
      const reset: PendingReset = {
        text: nextSentinel,
        target,
        startedAt: Date.now(),
        preResetSelection: preSel,
        preResetTextLen: preLen,
        dispatched: false,
        allowLocalSlide:
          allowLocalSlide ||
          (preLen === nextSentinel.length && Math.abs(preSel - target) <= 5),
        slidAfterReset: false,
        seq,
      };
      pendingResetRef.current = reset;

      if (deferNativeReset) {
        // Defer one tick so React TextInput commits its updated mostRecentEventCount after onChange
        // returns, preventing Android ReactEditText.canUpdateWithEventCount from dropping the reset.
        resetTimerRef.current = setTimeout(() => {
          resetTimerRef.current = null;
          dispatchNativeReset(reset);
        }, 0);
      } else {
        dispatchNativeReset(reset);
      }
    },
    [cancelResetTimers, dispatchNativeReset],
  );

  useEffect(() => {
    stateManager.setClearOSBuffer(clearInput);
    return () => {
      if (stateManager.clearOSBuffer === clearInput) {
        stateManager.setClearOSBuffer(undefined);
      }
    };
  }, [stateManager, clearInput]);

  const handleTextChange = (text: string, nativeCaret?: number) => {
    textChangeSeqRef.current++;
    pendingFallbackBackspacesRef.current = 0;
    if (backspaceFallbackTimerRef.current) {
      clearTimeout(backspaceFallbackTimerRef.current);
      backspaceFallbackTimerRef.current = null;
    }

    if (text === "") {
      nativeTextRef.current = "";
      lastSelectionRef.current = 0;
      pendingResetRef.current = null;
      previousSentinelBufferRef.current = null;
      cancelResetTimers();
      stateManager.backspace(1);
      clearInput(true);
      return;
    }

    const textSentinel = getSentinelType(text);
    const pending = pendingResetRef.current;

    let prevStr = nativeTextRef.current;
    let prevCaret = lastSelectionRef.current;
    let wasPending = pending !== null;

    // If Android applied our pending reset sentinel, diff against that reset buffer directly.
    if (pending) {
      if (textSentinel && textSentinel === getSentinelType(pending.text)) {
        prevStr = pending.text;
        // Derive the caret from the real native selection when available instead of assuming
        // the reset RAF already centered it. A held Backspace can edit the freshly mounted
        // buffer before that RAF runs; using the actual pre-edit caret avoids calculating zero
        // right headroom and re-triggering a reset on every keystroke.
        prevCaret =
          nativeCaret !== undefined && nativeCaret >= 0 && nativeCaret <= text.length
            ? Math.max(
                0,
                Math.min(
                  pending.text.length,
                  nativeCaret + (pending.text.length - text.length),
                ),
              )
            : pending.slidAfterReset
              ? lastSelectionRef.current
              : pending.target;
        pendingResetRef.current = null;
        previousSentinelBufferRef.current = null;
        wasPending = false;
        cancelResetTimers();
        // A held Backspace can delete from the freshly mounted buffer before the reset RAF
        // settles. Still record the reset jump so late selection echoes from the programmatic
        // reset commands cannot be mistaken for a cursor slide.
        rememberResetSelectionEchoes(pending);
        recentResetRef.current = {
          settledAt: Date.now(),
          fromSelection: pending.preResetSelection,
          target: pending.target,
        };
      } else if (!pending.dispatched) {
        // Pending reset hasn't even been sent to native yet; we'll re-schedule cleanly
        // after this edit rather than duplicating or dropping it.
      }
    } else if (
      textSentinel &&
      previousSentinelBufferRef.current &&
      textSentinel !== getSentinelType(nativeTextRef.current) &&
      textSentinel === getSentinelType(previousSentinelBufferRef.current.text)
    ) {
      prevStr = previousSentinelBufferRef.current.text;
      prevCaret = previousSentinelBufferRef.current.caret;
      wasPending = true;
    } else {
      previousSentinelBufferRef.current = null;
    }

    const { backspaceCount, insertText, forceReset, nextCaret } = computeSentinelDiff(
      prevStr,
      text,
      prevCaret,
    );

    if (backspaceCount > 0 && insertText.length > 0) {
      stateManager.replaceBeforeCursor(backspaceCount, insertText);
    } else if (backspaceCount > 0) {
      stateManager.backspace(backspaceCount);
    } else if (insertText.length > 0) {
      stateManager.insertAtCursor(insertText);
    }
    if (insertText.length > 0) {
      // A real edit means the user has resumed normal input; don't let a held reset's zero echo
      // suppress a later deliberate slide to column 0.
      clearResetZeroSelectionEcho();
    }

    const resolvedCaret =
      nativeCaret !== undefined && nativeCaret >= 0 && nativeCaret <= text.length
        ? nativeCaret
        : nextCaret;

    nativeTextRef.current = text;
    lastSelectionRef.current = resolvedCaret;

    if (forceReset || wasPending) {
      clearInput(true);
    }
  };

  const handleChange = (e: TextInputChangeEvent) => {
    const { text, selection } = e.nativeEvent;
    const nativeCaret =
      selection &&
      selection.start === selection.end &&
      selection.start >= 0 &&
      selection.start <= text.length
        ? selection.start
        : undefined;
    handleTextChange(text, nativeCaret);
  };

  const handleKeyPress = (e: TextInputKeyPressEvent) => {
    const { key } = e.nativeEvent;
    const normSel = stateManager.getNormalizedSelection();

    switch (key) {
      case "Backspace":
        // Recover if held Backspace reached caret 0 before clearInput landed on Android.
        if (lastSelectionRef.current <= 0 || nativeTextRef.current.length === 0) {
          const seq = textChangeSeqRef.current;
          pendingFallbackBackspacesRef.current += 1;
          if (!backspaceFallbackTimerRef.current) {
            backspaceFallbackTimerRef.current = setTimeout(() => {
              backspaceFallbackTimerRef.current = null;
              const count = pendingFallbackBackspacesRef.current;
              pendingFallbackBackspacesRef.current = 0;
              if (
                count > 0 &&
                textChangeSeqRef.current === seq &&
                (lastSelectionRef.current <= 0 || nativeTextRef.current.length === 0)
              ) {
                stateManager.backspace(count);
                clearInput(false);
              }
            }, 24);
          }
        }
        break;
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

  const handleSelectionChange = (e: TextInputSelectionChangeEvent) => {
    selectionChangeSeqRef.current++;
    const { start, end } = e.nativeEvent.selection;
    if (start !== end) return;

    const now = Date.now();
    const pending = pendingResetRef.current;
    if (pending !== null && pending.dispatched) {
      const elapsed = now - pending.startedAt;
      if (start === pending.target) {
        settleReset(pending, start);
        return;
      }

      // Transient 0 or buffer-end jumps emitted mid-replace while reset is settling on Android
      if (
        start === 0 ||
        start === pending.text.length ||
        start === pending.preResetTextLen
      ) {
        return;
      }

      if (elapsed < 1500) {
        if (pending.allowLocalSlide) {
          const steps = countSlideSteps(pending.text, lastSelectionRef.current, start);
          if (Math.abs(steps) <= REARM_EDGE_MARGIN && start <= pending.preResetTextLen) {
            lastSelectionRef.current = start;
            pending.slidAfterReset = true;
            clearResetZeroSelectionEcho();
            stateManager.moveCursorHorizontal(steps, true);
          }
        }
        return;
      }

      pendingResetRef.current = null;
    } else if (pending && start === 0) {
      // A reset is queued for the next tick; a zero selection arriving before dispatch is an
      // Android transient/echo, not a user slide to the left wall.
      return;
    }

    // Echoes from setSelection/text-replace commands can arrive after a reset was settled by the
    // next onChange event. Ignore them outright instead of moving the editor cursor.
    if (isResetSelectionEcho(start)) {
      return;
    }

    const maxKnownLen = nativeTextRef.current.length;
    const deferReset = Boolean(pending && !pending.dispatched);
    if (start > maxKnownLen) {
      // Native holds a longer buffer than JS expected (e.g. an earlier reset was dropped):
      // re-center native buffer instead of dropping all future slides.
      clearInput(deferReset);
      return;
    }

    const prev = lastSelectionRef.current;
    if (start === prev) return;

    // Ignore stale IME selection echoes from before a re-arm jump, as well as delayed
    // transient 0 from Android SpannableStringBuilder.replace arriving just after settleReset.
    const recent = recentResetRef.current;
    const delta = start - prev;
    if (recent && now - recent.settledAt < 250) {
      if (start === 0 && prev > 35) {
        return;
      }
      if (
        Math.abs(recent.target - recent.fromSelection) > 35 &&
        Math.abs(delta) > 35
      ) {
        // A large jump right after a reset is a stale native echo, not a real cursor slide.
        // Do not resync lastSelectionRef to it; the native caret may already have moved past
        // the reset target due to held Backspace/typing.
        return;
      }
    }

    // Unexpected OS focus/buffer collapse jumping straight to left or right wall
    if (start === 0 && prev > 35) {
      lastSelectionRef.current = 0;
      clearInput(deferReset);
      return;
    }
    if (maxKnownLen > 0 && start === maxKnownLen && prev < maxKnownLen - 35) {
      lastSelectionRef.current = maxKnownLen;
      clearInput(deferReset);
      return;
    }

    const moveSteps = countSlideSteps(nativeTextRef.current, prev, start);
    lastSelectionRef.current = start;
    clearResetZeroSelectionEcho();
    stateManager.moveCursorHorizontal(moveSteps, true);

    // Unconditionally re-center at physical buffer walls (0 or maxKnownLen) so sliding
    // in either direction can never lock up, even under rapid <250ms sweeps.
    const hitLeftWall = start === 0;
    const hitRightWall = maxKnownLen > 0 && start >= maxKnownLen;
    if (hitLeftWall || hitRightWall) {
      clearInput(deferReset, true);
      return;
    }

    // Soft re-arm near either margin when cooldown allows
    if (
      (start <= REARM_EDGE_MARGIN || start >= maxKnownLen - REARM_EDGE_MARGIN) &&
      (!recent || now - recent.settledAt > 250)
    ) {
      clearInput(deferReset, true);
    }
  };

  const focus = () => {
    const input = inputRef.current;
    if (input) {
      const keyboardVisible =
        isKeyboardVisible.current || KeyboardController.isVisible();
      if (input.isFocused() && !keyboardVisible) {
        input.blur();
        if (focusTimeoutRef.current) clearTimeout(focusTimeoutRef.current);
        focusTimeoutRef.current = setTimeout(() => {
          focusTimeoutRef.current = null;
          input.focus();
          clearInput();
        }, 10);
      } else {
        input.focus();
        clearInput();
      }
    }
  };

  return {
    inputRef,
    handleChange,
    handleTextChange,
    handleKeyPress,
    handleSelectionChange,
    focus,
  };
}
/**
 * EditorStateManager – the mutable, imperative core of the editor.
 *
 * This class is intentionally *not* React state.  It holds all the data
 * that changes on every keystroke (cursor, scroll offset, content) and is
 * read directly by the Skia canvas on every frame.  No React re-render is
 * triggered when the user types — only the native draw loop runs.
 *
 * The design separates *what* to draw from *how* to draw:
 *   - EditorStateManager answers "what" (cursor position, visible lines, etc.)
 *   - SkiaRenderer answers "how"  (paint calls, paragraphs, etc.)
 *
 * This class is also the future hook point for virtualization: once we know
 * the viewport height we can compute `firstVisibleLine` / `lastVisibleLine`
 * here and only expose that window.
 */

import {
  createEditorEngine,
  type EditorEngine,
  type LineEnding,
  type SyntaxLanguage,
  type SyntaxToken,
  type TextRange,
} from "editor-engine";
import type { SharedValue } from "react-native-reanimated";
import { withTiming, cancelAnimation, runOnJS } from "react-native-reanimated";
import { EDITOR_THEME } from "./theme";

// ── Types ────────────────────────────────────────────────────────────────────

export interface ScrollOffset {
  x: number;
  y: number;
}

export interface EditorEnginePreferences {
  insertSpaces?: boolean;
  lineEnding?: LineEnding;
}

export interface ViewportInfo {
  /** Height of the visible editor area in px. */
  height: number;
  /** Width of the visible editor area in px. */
  width: number;
}

export interface VisibleRange {
  /** 1-based first visible line (inclusive). */
  firstLine: number;
  /** 1-based last visible line (inclusive). */
  lastLine: number;
}

export interface FloatingMenuState {
  bounds: { x: number; y: number; width: number; height: number };
  isSelectionEmpty: boolean;
}

/** Callback fired when the canvas should repaint. */
export type InvalidateCallback = () => void;

export const INDENT_WIDTH = 2;
export const TAB_SIZE = INDENT_WIDTH;
export const LONG_LINE_THRESHOLD = 4096;
/** Keep the previous syntax colors during a rapid backspace burst, then recolor once idle. */
export const SYNTAX_DELETION_BURST_IDLE_MS = 150;

function hasLineBreak(text: string): boolean {
  return text.includes("\n") || text.includes("\r");
}

// ── Tab and Visual Column Utilities ──────────────────────────────────────────

/** First code point of an emoji that browsers/Android draw ~2 monospace cells wide. */
function isEmojiPresentation(cp: number): boolean {
  if (cp >= 0x1f000 && cp <= 0x1faff) return true;
  return (
    (cp >= 0x231a && cp <= 0x231b) || (cp >= 0x23e9 && cp <= 0x23ec) || cp === 0x23f0 || cp === 0x23f3 ||
    (cp >= 0x25fd && cp <= 0x25fe) || (cp >= 0x2614 && cp <= 0x2615) || (cp >= 0x2648 && cp <= 0x2653) ||
    cp === 0x267f || cp === 0x2693 || cp === 0x26a1 || (cp >= 0x26aa && cp <= 0x26ab) ||
    (cp >= 0x26bd && cp <= 0x26be) || (cp >= 0x26c4 && cp <= 0x26c5) || cp === 0x26ce || cp === 0x26d4 ||
    cp === 0x26ea || (cp >= 0x26f2 && cp <= 0x26f3) || cp === 0x26f5 || cp === 0x26fa || cp === 0x26fd ||
    cp === 0x2705 || (cp >= 0x270a && cp <= 0x270b) || cp === 0x2728 || cp === 0x274c || cp === 0x274e ||
    (cp >= 0x2753 && cp <= 0x2755) || cp === 0x2757 || (cp >= 0x2795 && cp <= 0x2797) || cp === 0x27b0 ||
    cp === 0x27bf || (cp >= 0x2b1b && cp <= 0x2b1c) || cp === 0x2b50 || cp === 0x2b55
  );
}
/** Fast pre-check: does the line contain anything that could be an emoji cluster? */
const MAY_HAVE_EMOJI =
  /[\uD800-\uDFFF\uFE0F\u20E3\u231A-\u231B\u23E9-\u23EC\u23F0\u23F3\u25FD-\u25FE\u2614-\u2615\u2648-\u2653\u267F\u2693\u26A1\u26AA-\u26AB\u26BD-\u26BE\u26C4-\u26C5\u26CE\u26D4\u26EA\u26F2-\u26F3\u26F5\u26FA\u26FD\u2705\u270A-\u270B\u2728\u274C\u274E\u2753-\u2755\u2757\u2795-\u2797\u27B0\u27BF\u2B1B-\u2B1C\u2B50\u2B55]/;

/** Is the grapheme cluster text[s, e) an emoji (drawn ~2 cells wide)? */
function isEmojiCluster(text: string, s: number, e: number): boolean {
  if (isEmojiPresentation(text.codePointAt(s) as number)) return true;
  for (let k = s + 1; k < e; k++) {
    const c = text.charCodeAt(k);
    if (c === 0xfe0f || c === 0x20e3) return true;
  }
  return false;
}

/**
 * UTF-16 column -> index in the tab-expanded line (every UTF-16 unit counts as 1).
 * NOT pixels. Used to slice syntax tokens in adjustTokensForTabs().
 */
export function columnToVisual(lineText: string, col: number, tabSize: number = TAB_SIZE): number {
  if (!lineText) return col;
  let visualCol = 0;
  const maxCol = Math.min(col, lineText.length);
  for (let i = 0; i < maxCol; i++) {
    if (lineText[i] === '\t') {
      visualCol += tabSize - (visualCol % tabSize);
    } else {
      visualCol += 1;
    }
  }
  if (col > lineText.length) {
    visualCol += (col - lineText.length);
  }
  return visualCol;
}

/** Inverse of columnToVisual() for plain text (units, not pixels). */
export function visualToColumn(lineText: string, visualCol: number, tabSize: number = TAB_SIZE): number {
  if (!lineText || visualCol <= 0) return 0;
  let curVisual = 0;
  let i = 0;
  while (i < lineText.length) {
    const isPair =
      i + 1 < lineText.length &&
      isHighSurrogate(lineText.charCodeAt(i)) &&
      isLowSurrogate(lineText.charCodeAt(i + 1));
    const step = isPair ? 2 : 1;
    const advance = lineText[i] === '\t' ? (tabSize - (curVisual % tabSize)) : step;
    if (curVisual + advance / 2 >= visualCol) {
      return i;
    }
    curVisual += advance;
    i += step;
    if (curVisual >= visualCol) {
      return i;
    }
  }
  return lineText.length;
}

/** Width of one emoji in monospace cells. Measured at startup (setEmojiCells), 2 until then. */
let EMOJI_CELLS = 2;
/** Upper bound for EMOJI_CELLS (also used as a cheap width guard in the renderer). */
export const EMOJI_CELLS_MAX = 3;
export function setEmojiCells(cells: number): void {
  EMOJI_CELLS = Number.isFinite(cells) && cells >= 1.5 && cells <= EMOJI_CELLS_MAX ? cells : 2;
}

/**
 * Horizontal PIXEL position of UTF-16 column `col`, in monospace cells (fractional).
 * Matches how the line is really drawn: tabs are expanded to spaces by UTF-16 unit count
 * (same as expandTabs), plain units are 1 cell, and every emoji cluster is EMOJI_CELLS wide.
 */
export function columnToCells(lineText: string, col: number, tabSize: number = TAB_SIZE): number {
  if (!lineText) return col;
  if (!MAY_HAVE_EMOJI.test(lineText)) return columnToVisual(lineText, col, tabSize);
  const len = lineText.length;
  const maxCol = Math.min(col, len);
  let units = 0; // position in the tab-expanded string
  let cells = 0; // position in pixels / charWidth
  let i = 0;
  while (i < maxCol) {
    if (lineText[i] === '\t') {
      const spaces = tabSize - (units % tabSize);
      units += spaces;
      cells += spaces;
      i++;
      continue;
    }
    const end = nextGraphemeColumn(lineText, i);
    if (isEmojiCluster(lineText, i, end)) {
      if (end > maxCol) break; // cursor inside the cluster: stay at its start
      units += end - i;
      cells += EMOJI_CELLS;
      i = end;
    } else {
      units += 1;
      cells += 1;
      i++;
    }
  }
  if (col > len) cells += col - len;
  return cells;
}

/** Inverse of columnToCells(): nearest UTF-16 column for a (fractional) position in cells. */
export function cellsToColumn(lineText: string, cells: number, tabSize: number = TAB_SIZE): number {
  if (!lineText || cells <= 0) return 0;
  if (!MAY_HAVE_EMOJI.test(lineText)) return visualToColumn(lineText, cells, tabSize);
  const len = lineText.length;
  let units = 0;
  let cur = 0;
  let i = 0;
  while (i < len) {
    let advance: number;
    let end: number;
    let unitAdvance: number;
    if (lineText[i] === '\t') {
      advance = tabSize - (units % tabSize);
      unitAdvance = advance;
      end = i + 1;
    } else {
      end = nextGraphemeColumn(lineText, i);
      if (isEmojiCluster(lineText, i, end)) {
        advance = EMOJI_CELLS;
        unitAdvance = end - i;
      } else {
        advance = 1;
        unitAdvance = 1;
        end = i + 1;
      }
    }
    if (cur + advance / 2 >= cells) return i;
    cur += advance;
    units += unitAdvance;
    if (cur >= cells) return end;
    i = end;
  }
  return len;
}

/** Pixel width, in cells, of an already tab-expanded line. Used for the horizontal scroll range. */
export function lineWidthCells(expandedLine: string): number {
  if (!MAY_HAVE_EMOJI.test(expandedLine) && !expandedLine.includes("\t")) {
    return expandedLine.length;
  }
  return columnToCells(expandedLine, expandedLine.length);
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}
function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}
function cpStart(text: string, end: number): number {
  // start index of the code point that ends at `end` (end > 0)
  const lo = text.charCodeAt(end - 1);
  if (end >= 2 && lo >= 0xdc00 && lo <= 0xdfff) {
    const hi = text.charCodeAt(end - 2);
    if (hi >= 0xd800 && hi <= 0xdbff) return end - 2;
  }
  return end - 1;
}
function cpAt(text: string, i: number): number {
  return text.codePointAt(i) as number;
}
function cpLen(cp: number): number {
  return cp > 0xffff ? 2 : 1;
}
function isRegionalIndicator(cp: number): boolean {
  return cp >= 0x1f1e6 && cp <= 0x1f1ff;
}
/** Zero-width joiner, variation selectors, skin-tone modifiers, combining marks, keycap, emoji tags. */
function isExtend(cp: number): boolean {
  return (
    cp === 0x200d || cp === 0x200c ||
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0x1f3fb && cp <= 0x1f3ff) ||
    (cp >= 0xe0020 && cp <= 0xe007f)
  );
}
function isPictographic(cp: number): boolean {
  return (cp >= 0x1f000 && cp <= 0x1faff) || (cp >= 0x2190 && cp <= 0x2bff) || cp === 0xa9 || cp === 0xae;
}

/** Column of the start of the grapheme cluster that ends at `col` (emoji-aware). */
export function prevGraphemeColumn(text: string, col: number): number {
  if (col <= 0) return 0;
  if (col > text.length) col = text.length;
  let i = cpStart(text, col);
  let cp = cpAt(text, i);
  if (isRegionalIndicator(cp)) {
    let n = 1;
    let j = i;
    while (j > 0) {
      const k = cpStart(text, j);
      if (!isRegionalIndicator(cpAt(text, k))) break;
      n++;
      j = k;
    }
    return n % 2 === 0 ? cpStart(text, i) : i;
  }
  for (;;) {
    if (i <= 0) return 0;
    if (isExtend(cp)) {
      i = cpStart(text, i);
      cp = cpAt(text, i);
      continue;
    }
    // base character; a ZWJ right before it joins it to the previous emoji
    if (i >= 2 && text.charCodeAt(i - 1) === 0x200d && isPictographic(cp)) {
      const z = i - 1;
      const prev = cpStart(text, z);
      if (isPictographic(cpAt(text, prev)) || isExtend(cpAt(text, prev))) {
        i = prev;
        cp = cpAt(text, i);
        continue;
      }
    }
    return i;
  }
}

/** Column just after the grapheme cluster that starts at `col` (emoji-aware). */
export function nextGraphemeColumn(text: string, col: number): number {
  const len = text.length;
  if (col >= len) return len;
  let cp = cpAt(text, col);
  let j = col + cpLen(cp);
  if (isRegionalIndicator(cp)) {
    if (j < len && isRegionalIndicator(cpAt(text, j))) j += cpLen(cpAt(text, j));
    return j;
  }
  let pict = isPictographic(cp);
  while (j < len) {
    const nx = cpAt(text, j);
    if (isExtend(nx)) {
      j += cpLen(nx);
      if (nx === 0x200d && pict && j < len && isPictographic(cpAt(text, j))) {
        j += cpLen(cpAt(text, j));
      }
      continue;
    }
    break;
  }
  return j;
}

/** Column one "character" to the left (steps over a whole surrogate pair). */
export function prevColumnInText(text: string, col: number): number {
  if (col <= 0) return 0;
  if (col >= 2 && isLowSurrogate(text.charCodeAt(col - 1)) && isHighSurrogate(text.charCodeAt(col - 2))) {
    return col - 2;
  }
  return col - 1;
}
/** Column one "character" to the right (steps over a whole surrogate pair). */
export function nextColumnInText(text: string, col: number): number {
  if (col >= text.length) return text.length;
  if (isHighSurrogate(text.charCodeAt(col)) && isLowSurrogate(text.charCodeAt(col + 1))) {
    return col + 2;
  }
  return col + 1;
}
/** If col is in the MIDDLE of a surrogate pair, move it to just before the pair. */
export function snapColumnInText(text: string, col: number): number {
  if (col > 0 && col < text.length && isHighSurrogate(text.charCodeAt(col - 1)) && isLowSurrogate(text.charCodeAt(col))) {
    return col - 1;
  }
  return col;
}

/**
 * Snap `col` to the start of its grapheme cluster if it lies inside a surrogate pair,
 * ZWJ emoji sequence, variation selector, combining mark, skin tone, or flag pair.
 * Bounded to at most 32 UTF-16 code units so it is always O(1).
 */
export function snapToGraphemeBoundary(text: string, col: number): number {
  if (col <= 0) return 0;
  if (col >= text.length) return text.length;
  col = snapColumnInText(text, col);
  // Fast ASCII path
  const cur = text.charCodeAt(col);
  const prev = text.charCodeAt(col - 1);
  if (cur < 0x80 && prev < 0x80) return col;
  // Walk back up to 32 UTF-16 units to find a safe cluster start, then step forward
  let scanStart = Math.max(0, col - 32);
  scanStart = snapColumnInText(text, scanStart);
  while (scanStart > 0 && isExtend(cpAt(text, scanStart))) {
    scanStart = cpStart(text, scanStart);
  }
  let pos = scanStart;
  while (pos < col) {
    const next = nextGraphemeColumn(text, pos);
    if (next > col) return pos;
    pos = next;
  }
  return col;
}

export function expandTabs(lineText: string, tabSize: number = TAB_SIZE): string {
  if (!lineText.includes('\t')) return lineText;
  let result = "";
  let visualCol = 0;
  for (let i = 0; i < lineText.length; i++) {
    if (lineText[i] === '\t') {
      const spaces = tabSize - (visualCol % tabSize);
      result += " ".repeat(spaces);
      visualCol += spaces;
    } else {
      result += lineText[i];
      visualCol++;
    }
  }
  return result;
}

// ── Class ────────────────────────────────────────────────────────────────────

export class EditorStateManager {
  // ── Engine ───────────────────────────────────────────────────────────────
  readonly engine: EditorEngine;

  // ── Cursor ───────────────────────────────────────────────────────────────
  /** 1-based line, 0-based column. */
  cursorLine = 1;
  cursorColumn = 0;

  // ── JSI Cache (eliminates redundant getLine / lineCount crossings per keystroke) ──
  private _cachedLineCount = 1;
  private _cachedLineNum = -1;
  private _cachedLineText = "";

  private invalidateLineCache() {
    this._cachedLineNum = -1;
    this._cachedLineText = "";
    this._cachedLineCount = this.engine.lineCount;
  }

  primeCursorLineCache(lineNum: number, text: string) {
    this._cachedLineNum = lineNum;
    this._cachedLineText = text;
  }

  getLineCached(lineNum: number): string {
    if (this._cachedLineNum === lineNum) {
      return this._cachedLineText;
    }
    const text = this.engine.getLine(lineNum);
    this._cachedLineNum = lineNum;
    this._cachedLineText = text;
    return text;
  }

  get lineCount(): number {
    return this._cachedLineCount;
  }

  /** Newline normalization is now handled in C++ inside HybridEditorEngine (zero JS regex stall). */
  private normalizeNewlines(text: string): string {
    return text;
  }

  /** Dynamic gutter width that expands cleanly for 100k / 1M+ line files. */
  get gutterWidth(): number {
    const digits = Math.max(4, Math.floor(Math.log10(Math.max(1, this._cachedLineCount))) + 1);
    const needed =
      this.charWidth > 0
        ? Math.ceil(digits * this.charWidth) + EDITOR_THEME.gutterPaddingRight + 14
        : EDITOR_THEME.gutterWidth;
    return Math.max(EDITOR_THEME.gutterWidth, needed);
  }

  /** Fetch a bounded slice around `col` on ultra-long lines to avoid multi-MB JSI copies. */
  getLineSliceAround(lineNum: number, col: number, radius: number = 64): { text: string; startCol: number; lineLen: number } {
    const lineLen = this.engine.getLineLength(lineNum);
    if (lineLen <= LONG_LINE_THRESHOLD) {
      return { text: this.getLineCached(lineNum), startCol: 0, lineLen };
    }
    const rawStart = Math.max(0, col - radius);
    const startCol = rawStart > 0
      ? this.engine.getPositionAt(this.engine.getOffsetAt(lineNum, rawStart)).column
      : 0;
    const endCol = Math.min(lineLen, col + radius);
    const text = this.engine.getTextInRange({
      startLine: lineNum,
      startColumn: startCol,
      endLine: lineNum,
      endColumn: endCol,
    });
    return { text, startCol, lineLen };
  }

  // ── Selection ────────────────────────────────────────────────────────────
  selection: TextRange | null = null;
  activeHandle: 'start' | 'end' | null = null;
  isDraggingSelection: boolean = false;
  isFingerScrolling: boolean = false;
  _initialWordSelection: TextRange | null = null;
  floatingMenuVisible: boolean = true;
  floatingMenuSize: { width: number; height: number } = { width: 200, height: 40 };

  setFloatingMenuSize(width: number, height: number) {
    if (this.floatingMenuSize.width === width && this.floatingMenuSize.height === height) return;
    this.floatingMenuSize = { width, height };
    if (this.selection && this.floatingMenuVisible && !this.isDraggingSelection && !this.isScrolling) {
      this._lastMenuSnapshot = ""; // Ensure bounds refresh immediately on next notifyUI
      this.notifyUI();
    }
  }

  getFloatingMenuBounds(): { x: number; y: number; width: number; height: number } | null {
    const selection = this.selection;
    if (
      !selection ||
      this.isDraggingSelection ||
      !this.floatingMenuVisible ||
      this.isScrolling
    ) {
      return null;
    }

    const normalized = this.getNormalizedSelection() ?? selection;
    const startLine = normalized.startLine;
    const endLine = normalized.endLine;
    const lineY = this.getLineY(startLine);
    const width = this.floatingMenuSize.width;
    const height = this.floatingMenuSize.height;
    let y = lineY - this.scrollOffset.y - height - 5;

    if (y < 10) {
      const endLineY = this.getLineY(endLine);
      y = endLineY - this.scrollOffset.y + EDITOR_THEME.lineHeight + 45;
    }

    if (y < 10) {
      y = 50;
    }

    if (this.viewport.height > 0 && y > this.viewport.height - 20) {
      return null;
    }

    // Center horizontally over the selection and keep the menu inside the viewport.
    const startX = this.getCursorXFor(normalized.startColumn, startLine);
    const endX = this.getCursorXFor(normalized.endColumn, endLine);
    const anchorX = startLine === endLine ? (startX + endX) / 2 : startX;
    const margin = 8;
    let x = anchorX - width / 2;
    if (this.viewport.width > 0) {
      x = Math.min(x, Math.max(margin, this.viewport.width - width - margin));
    }
    x = Math.max(margin, x);

    return {
      x,
      y,
      width,
      height,
    };
  }

  get floatingMenuBounds(): { x: number; y: number; width: number; height: number } | null {
    return this.getFloatingMenuBounds();
  }

  clearOSBuffer?: () => void;

  setClearOSBuffer(fn: (() => void) | undefined) {
    this.clearOSBuffer = fn;
  }

  setCharWidth(charWidth: number) {
    this.charWidth = charWidth;
  }

  getNormalizedSelection(): TextRange | null {
    if (!this.selection || (this.selection.startLine === this.selection.endLine && this.selection.startColumn === this.selection.endColumn)) return null;
    const { startLine, startColumn, endLine, endColumn } = this.selection;
    if (startLine > endLine || (startLine === endLine && startColumn > endColumn)) {
      return { startLine: endLine, startColumn: endColumn, endLine: startLine, endColumn: startColumn };
    }
    return this.selection;
  }

  clearSelection() {
    this.selection = null;
  }

  // ── Scroll & Reanimated Shared Values ───────────────────────────────────
  private _scrollOffsetInternal: ScrollOffset = { x: 0, y: 0 };
  private _scrollOffsetView: ScrollOffset = { x: 0, y: 0 };
  /** Last scroll position we COMMANDED from scrollToCursor (valid until _scrollTargetUntil). */
  private _scrollTargetX = 0;
  private _scrollTargetY = 0;
  private _scrollTargetUntil = 0;
  private _scrollXShared: SharedValue<number> | null = null;
  private _scrollYShared: SharedValue<number> | null = null;
  private _maxScrollXShared: SharedValue<number> | null = null;
  private _maxScrollYShared: SharedValue<number> | null = null;
  private _isScrollingShared: SharedValue<boolean> | null = null;

  get scrollOffset(): ScrollOffset {
    if (this._scrollXShared && this._scrollYShared) {
      const x = this._scrollXShared.value;
      const y = this._scrollYShared.value;
      if (this._scrollOffsetView.x !== x || this._scrollOffsetView.y !== y) {
        this._scrollOffsetView.x = x;
        this._scrollOffsetView.y = y;
      }
      return this._scrollOffsetView;
    }
    return this._scrollOffsetInternal;
  }

  set scrollOffset(val: ScrollOffset) {
    this._scrollOffsetInternal = val;
    if (this._scrollXShared) this._scrollXShared.value = val.x;
    if (this._scrollYShared) this._scrollYShared.value = val.y;
  }

  get isScrolling(): boolean {
    return this._isScrollingShared ? this._isScrollingShared.value : (this.isFingerScrolling || this.isMomentumScrolling());
  }

  setScrollSharedValues(
    scrollX: SharedValue<number>,
    scrollY: SharedValue<number>,
    maxScrollX: SharedValue<number>,
    maxScrollY: SharedValue<number>,
    isScrolling?: SharedValue<boolean>,
  ) {
    this._scrollXShared = scrollX;
    this._scrollYShared = scrollY;
    this._maxScrollXShared = maxScrollX;
    this._maxScrollYShared = maxScrollY;
    if (isScrolling) this._isScrollingShared = isScrolling;
    this.updateMaxScrollShared();
  }

  /**
   * Save the latest UI-thread scroll position back into the manager and
   * detach the shared values. Called when the canvas switches documents so
   * this document can be restored later without sharing values with another.
   */
  detachScrollSharedValues() {
    if (this._scrollXShared && this._scrollYShared) {
      this._scrollOffsetInternal = {
        x: this._scrollXShared.value,
        y: this._scrollYShared.value,
      };
    }
    this._scrollXShared = null;
    this._scrollYShared = null;
    this._maxScrollXShared = null;
    this._maxScrollYShared = null;
    this._isScrollingShared = null;
    this._lastMaxScrollX = -1;
    this._lastMaxScrollY = -1;
  }

  private _lastMaxScrollX = -1;
  private _lastMaxScrollY = -1;

  updateMaxScrollShared() {
    const mx = this.maxScrollX;
    const my = this.maxScrollY;
    if (this._maxScrollXShared && mx !== this._lastMaxScrollX) {
      this._lastMaxScrollX = mx;
      this._maxScrollXShared.value = mx;
    }
    if (this._maxScrollYShared && my !== this._lastMaxScrollY) {
      this._lastMaxScrollY = my;
      this._maxScrollYShared.value = my;
    }
  }

  // ── Viewport (set by the canvas on layout) ───────────────────────────────
  viewport: ViewportInfo = { height: 0, width: 0 };
  isKeyboardVisible: boolean = false;
  keyboardHeight: number = 0;
  charWidth: number = 0;

  // ── Invalidation & Lifecycle Callbacks ───────────────────────────────────
  private _invalidate: InvalidateCallback | null = null;
  private _onCursorActivity: (() => void) | null = null;
  private _onProgrammaticScrollEnd: (() => void) | null = null;
  private _onResetScroll: (() => void) | null = null;
  private _onViewStateChange: (() => void) | null = null;
  private _onDocumentChange: (() => void) | null = null;
  private _onContentChange: (() => void) | null = null;
  private _lastModified = false;
  private _disposed = false;
  private _uiLifecycleLeases = 0;
  private _disposeRequested = false;
  private _disposeTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Hold the underlying engine alive while a React editor view can still call
   * into this manager. Call the returned release function from effect cleanup,
   * after all event/scroll/input callbacks have been detached.
   */
  acquireUILifecycle(): () => void {
    if (this._disposed) return () => {};
    if (this._disposeTimer !== null) {
      clearTimeout(this._disposeTimer);
      this._disposeTimer = null;
    }
    this._uiLifecycleLeases += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this._uiLifecycleLeases = Math.max(0, this._uiLifecycleLeases - 1);
      if (this._uiLifecycleLeases === 0 && this._disposeRequested) {
        this.dispose();
      }
    };
  }

  /**
   * Schedule disposal after the document leaves the store. Mounted React views
   * keep the engine alive until their cleanup releases the UI lifecycle lease.
   */
  requestDispose() {
    if (this._disposed || this._disposeRequested) return;
    this._disposeRequested = true;
    if (this._uiLifecycleLeases > 0) return;
    this._disposeTimer = setTimeout(() => {
      this._disposeTimer = null;
      if (this._uiLifecycleLeases === 0) {
        this.dispose();
      }
    }, 0);
  }

  setOnCursorActivity(cb: (() => void) | null) {
    this._onCursorActivity = cb;
  }

  setOnDocumentChange(cb: (() => void) | null) {
    this._onDocumentChange = cb;
  }

  /** Called when cursor/scroll view state changes and should be persisted. */
  setOnViewStateChange(cb: (() => void) | null) {
    this._onViewStateChange = cb;
  }

  notifyViewStateChanged() {
    if (this._disposed) return;
    this._onViewStateChange?.();
  }

  /** Called after every edit operation (typing, deletion, paste, undo/redo, indent). */
  setOnContentChange(cb: (() => void) | null) {
    this._onContentChange = cb;
  }

  private _contentRevision = 0;
  private _renderRevision = 0;

  /** Monotonic revision for document text changes (line/window text cache key). */
  get contentRevision(): number {
    return this._contentRevision;
  }

  /** Monotonic revision for visible render inputs (text or syntax token changes). */
  get renderRevision(): number {
    return this._renderRevision;
  }

  private notifyContentChanged() {
    this._contentRevision += 1;
    this._onContentChange?.();
  }

  setOnProgrammaticScrollEnd(cb: (() => void) | null) {
    this._onProgrammaticScrollEnd = cb;
  }

  setOnResetScroll(cb: (() => void) | null) {
    this._onResetScroll = cb;
  }

  constructor() {
    this.engine = createEditorEngine();
    // Keep the Nitro object out of Object.keys()/for...in traversal. React
    // Native's dev render logger diffs props by walking enumerable fields, and
    // reading getters on a disposed HybridEditorEngine throws.
    Object.defineProperty(this, "engine", { enumerable: false });
    this.engine.tabSize = INDENT_WIDTH;
    this.engine.loadContent("");
    this.invalidateLineCache();
  }

  // ── UI Subscription (for React overlays — React Compiler safe immutable snapshots) ─
  private _uiListeners = new Set<() => void>();
  private _lastMenuSnapshot = "hidden";
  private _lastMenuState: FloatingMenuState | null = null;

  get cachedFloatingMenuState(): FloatingMenuState | null {
    return this._lastMenuState;
  }
  get cachedFloatingMenuSnapshot(): string {
    return this._lastMenuSnapshot;
  }
  get cachedFloatingMenuBounds(): { x: number; y: number; width: number; height: number } | null {
    return this._lastMenuState ? this._lastMenuState.bounds : null;
  }

  subscribeUI = (listener: () => void) => {
    this._uiListeners.add(listener);
    return () => {
      this._uiListeners.delete(listener);
    };
  };

  notifyUI() {
    if (this._disposed) return;
    const current = this.floatingMenuSnapshot;
    if (current !== this._lastMenuSnapshot) {
      this._lastMenuSnapshot = current;
      const bounds = this.getFloatingMenuBounds();
      const sel = this.selection;
      if (bounds && sel) {
        this._lastMenuState = {
          bounds,
          isSelectionEmpty:
            sel.startLine === sel.endLine && sel.startColumn === sel.endColumn,
        };
      } else {
        this._lastMenuState = null;
      }
      this._uiListeners.forEach((cb) => cb());
    }
  }

  get floatingMenuSnapshot(): string {
    const sel = this.selection;
    if (!sel || this.isDraggingSelection || !this.floatingMenuVisible || this.isScrolling) {
      return "hidden";
    }
    const selStr = `${sel.startLine}:${sel.startColumn}-${sel.endLine}:${sel.endColumn}`;
    return `${selStr},${Math.round(this.scrollOffset.y)},${Math.round(this.scrollOffset.x)},${this.viewport.height},${this.viewport.width}`;
  }

  /**
   * Register a callback that the Skia layer calls to know when to redraw.
   * Returns a cleanup function.
   */
  setInvalidate(cb: InvalidateCallback): () => void {
    this._invalidate = cb;
    return () => {
      this._invalidate = null;
    };
  }

  /** Notify the canvas that it should repaint. */
  invalidate() {
    if (this._disposed) return;
    this.updateMaxScrollShared();
    this._invalidate?.();
    this.notifyUI();
  }

  /** Refresh the dirty indicator only after operations that can edit content. */
  private refreshModifiedState() {
    const modified = this.engine.modified;
    if (modified !== this._lastModified) {
      this._lastModified = modified;
      this._onDocumentChange?.();
    }
  }

  private invalidateContentChanged() {
    this.invalidate();
    this.refreshModifiedState();
  }

  isModified(): boolean {
    return this._disposed ? false : this.engine.modified;
  }

  getContent(): string {
    return this._disposed ? "" : this.engine.getContent();
  }

  markSaved() {
    if (this._disposed) return;
    this.engine.markSaved();
    this.invalidateContentChanged();
  }

  setLanguage(language: SyntaxLanguage) {
    if (this._disposed) return;
    if (this.engine.language === language) return;
    this.engine.language = language;
    this.resetSyntaxRefreshPolling();
    this.syncSyntaxRefreshTimer();
    this.invalidate();
  }

  applyPreferences(preferences: EditorEnginePreferences) {
    if (this._disposed) return;
    if (preferences.insertSpaces !== undefined) {
      this.engine.insertSpaces = preferences.insertSpaces;
    }
    if (preferences.lineEnding !== undefined) {
      this.engine.lineEnding = preferences.lineEnding;
    }
  }

  private _syntaxRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private _syntaxRefreshAttempts = 0;
  private _syntaxTokenCacheKey = "";
  private _syntaxTokenCache: SyntaxToken[] = [];
  private _syntaxDeletionBurstTimer: ReturnType<typeof setTimeout> | null = null;
  private _syntaxDeletionBurstActive = false;
  private _syntaxDeletionBurstTokens: SyntaxToken[] | null = null;

  private invalidateSyntaxTokens() {
    this._renderRevision += 1;
    this._syntaxTokenCacheKey = "";
    this._syntaxTokenCache = [];
  }

  /** Cancel pending syntax polling without discarding already-fetched tokens. */
  private clearSyntaxRefreshTimer() {
    if (this._syntaxRefreshTimer) {
      clearTimeout(this._syntaxRefreshTimer);
      this._syntaxRefreshTimer = null;
    }
    this._syntaxRefreshAttempts = 0;
  }

  private cancelSyntaxDeletionBurst() {
    if (this._syntaxDeletionBurstTimer) {
      clearTimeout(this._syntaxDeletionBurstTimer);
      this._syntaxDeletionBurstTimer = null;
    }
    this._syntaxDeletionBurstActive = false;
    this._syntaxDeletionBurstTokens = null;
  }

  /**
   * During a held Backspace, keep the last syntax token snapshot and skip token
   * fetches/polling so the UI preserves the previous colors while deleting. The
   * idle timer ends the burst and triggers one recoloring pass.
   */
  private holdSyntaxDuringDeletionBurst() {
    if (this._disposed) return;
    if (!this._syntaxDeletionBurstActive) {
      this._syntaxDeletionBurstActive = true;
      this._syntaxDeletionBurstTokens = this._syntaxTokenCache;
      this.clearSyntaxRefreshTimer();
    }
    if (this._syntaxDeletionBurstTimer) {
      clearTimeout(this._syntaxDeletionBurstTimer);
    }
    this._syntaxDeletionBurstTimer = setTimeout(() => {
      this._syntaxDeletionBurstTimer = null;
      this.endSyntaxDeletionBurst();
    }, SYNTAX_DELETION_BURST_IDLE_MS);
  }

  private endSyntaxDeletionBurst() {
    this._syntaxDeletionBurstActive = false;
    this._syntaxDeletionBurstTokens = null;
    if (this._disposed) return;
    this.resetSyntaxRefreshPolling();
    this.syncSyntaxRefreshTimer();
    this.invalidate();
  }

  /** Cancel pending syntax polling and restart backoff after a document change. */
  private resetSyntaxRefreshPolling() {
    this.cancelSyntaxDeletionBurst();
    this.clearSyntaxRefreshTimer();
    this.invalidateSyntaxTokens();
  }

  /**
   * Get syntax tokens for a viewport range, reusing the last result while the
   * document and range are unchanged (selection drags, repeated invalidations).
   */
  getSyntaxTokens(startLine: number, endLine: number): SyntaxToken[] {
    if (this._disposed) return [];
    if (this._syntaxDeletionBurstActive) {
      // Keep the pre-burst colors frozen across viewport changes too.
      return this._syntaxDeletionBurstTokens ?? this._syntaxTokenCache;
    }
    const cacheKey = `${startLine}:${endLine}`;
    if (this._syntaxTokenCacheKey === cacheKey) {
      return this._syntaxTokenCache;
    }
    const tokens = this.engine.getSyntaxTokens(startLine, endLine);
    this._syntaxTokenCacheKey = cacheKey;
    this._syntaxTokenCache = tokens;
    return tokens;
  }

  /**
   * Check whether background Tree-sitter has finished or is still parsing,
   * and trigger a single repaint once the new syntax tree is ready.
   */
  syncSyntaxRefreshTimer() {
    if (this._disposed || this._syntaxDeletionBurstActive) return;
    const status = this.engine.getSyntaxStatus();
    if (status === 2) {
      this.resetSyntaxRefreshPolling();
      this.invalidate();
      return;
    }
    if (status === 1) {
      if (this._syntaxRefreshTimer) return;
      // Poll with capped exponential backoff until the background parse finishes.
      const delay = Math.min(1200, 150 * 2 ** Math.min(this._syntaxRefreshAttempts, 3));
      this._syntaxRefreshAttempts++;
      this._syntaxRefreshTimer = setTimeout(() => {
        this._syntaxRefreshTimer = null;
        if (this._disposed) return;
        this.syncSyntaxRefreshTimer();
      }, delay);
      return;
    }
    this.clearSyntaxRefreshTimer();
  }

  private maybeResetMaxLineWidth(multiLine = false) {
    if (multiLine || this.cursorLine === this.maxRenderedLineNum) {
      this.maxRenderedLineLength = 0;
      this.maxRenderedLineNum = 0;
    }
  }

  // ── Content ──────────────────────────────────────────────────────────────

  loadContent(text: string) {
    if (this._disposed) return;
    this.engine.loadContent(text);
    this._contentRevision += 1;
    this.invalidateLineCache();
    this.cursorLine = 1;
    this.cursorColumn = 0;
    this.selection = null;
    this.scrollOffset = { x: 0, y: 0 };
    this._scrollTargetX = 0;
    this._scrollTargetY = 0;
    this._scrollTargetUntil = 0;
    this._lastMaxScrollX = -1;
    this._lastMaxScrollY = -1;
    this.maxRenderedLineLength = 0;
    this.maxRenderedLineNum = 0;
    this.resetSyntaxRefreshPolling();
    this._onResetScroll?.();
    this.invalidateContentChanged();
    this.syncSyntaxRefreshTimer();
  }

  // ── Text Input ───────────────────────────────────────────────────────────

  /**
   * Insert text at the current cursor position.
   * Called by the TextInput bridge when the user types.
   */
  insertAtCursor(text: string) {
    if (this._disposed) return;
    const normalized = this.normalizeNewlines(text);
    const normSel = this.getNormalizedSelection();
    const multiLine = Boolean(normSel && normSel.startLine !== normSel.endLine) || hasLineBreak(text);
    this.maybeResetMaxLineWidth(multiLine);
    if (normSel) {
      const newPos = this.engine.replaceText(normSel, normalized);
      this.invalidateLineCache();
      this.setCursorTrusted(newPos.line, newPos.column);
    } else {
      const newPos = this.engine.insertText(
        this.cursorLine,
        this.cursorColumn,
        normalized,
      );
      this.invalidateLineCache();
      this.setCursorTrusted(newPos.line, newPos.column);
    }
    this.resetSyntaxRefreshPolling();
    this.scrollToCursor();
    this.invalidateContentChanged();
    this.notifyContentChanged();
  }

  /**
   * Atomically replace `backspaceCount` UTF-16 code units before the cursor with `newText`
   * in a single C++ replaceText call, single undo entry, and single render invalidation.
   */
  replaceBeforeCursor(backspaceCount: number, newText: string) {
    if (this._disposed) return;
    const normalized = this.normalizeNewlines(newText);
    const isDeletion = backspaceCount > 0 && normalized.length === 0;
    const normSel = this.getNormalizedSelection();
    if (normSel) {
      this.maybeResetMaxLineWidth(normSel.startLine !== normSel.endLine || hasLineBreak(newText));
      const newPos = this.engine.replaceText(normSel, normalized);
      this.invalidateLineCache();
      this.setCursorTrusted(newPos.line, newPos.column);
      if (isDeletion) {
        this.holdSyntaxDuringDeletionBurst();
      } else {
        this.resetSyntaxRefreshPolling();
      }
      this.scrollToCursor();
      this.invalidateContentChanged();
      this.notifyContentChanged();
      return;
    }

    let line = this.cursorLine;
    let col = this.cursorColumn;
    if (backspaceCount === 1) {
      if (col > 0) {
        const slice = this.getLineSliceAround(line, col, 32);
        col = slice.startCol + prevGraphemeColumn(slice.text, col - slice.startCol);
      } else if (line > 1) {
        line--;
        col = this.engine.getLineLength(line);
      }
    } else if (backspaceCount > 1) {
      let remaining = backspaceCount;
      while (remaining > 0 && (line > 1 || col > 0)) {
        if (col === 0) {
          line--;
          col = this.engine.getLineLength(line);
          remaining -= 1;
          continue;
        }
        const take = Math.min(col, remaining);
        col -= take;
        remaining -= take;
      }
      const slice = this.getLineSliceAround(line, col, 32);
      col = slice.startCol + snapToGraphemeBoundary(slice.text, col - slice.startCol);
    }

    this.maybeResetMaxLineWidth(line !== this.cursorLine || hasLineBreak(newText));
    const newPos = this.engine.replaceText(
      {
        startLine: line,
        startColumn: col,
        endLine: this.cursorLine,
        endColumn: this.cursorColumn,
      },
      normalized,
    );
    this.invalidateLineCache();
    this.setCursorTrusted(newPos.line, newPos.column);
    if (isDeletion) {
      this.holdSyntaxDuringDeletionBurst();
    } else {
      this.resetSyntaxRefreshPolling();
    }
    this.scrollToCursor();
    this.invalidateContentChanged();
    this.notifyContentChanged();
  }

  insertPair(openStr: string, closeStr: string) {
    if (this._disposed) return;
    const normSel = this.getNormalizedSelection();
    this.maybeResetMaxLineWidth(true);
    if (normSel) {
      const text = this.engine.getTextInRange(normSel);
      const newPos = this.engine.replaceText(normSel, openStr + text + closeStr);
      this.invalidateLineCache();
      this.setCursorTrusted(newPos.line, newPos.column);
    } else {
      const newPos = this.engine.insertText(this.cursorLine, this.cursorColumn, openStr + closeStr);
      this.invalidateLineCache();
      this.setCursorTrusted(newPos.line, newPos.column - closeStr.length);
    }
    this.resetSyntaxRefreshPolling();
    this.clearOSBuffer?.();
    this.scrollToCursor();
    this.invalidateContentChanged();
    this.notifyContentChanged();
  }

  copy(): string | null {
    if (this._disposed) return null;
    const normSel = this.getNormalizedSelection();
    if (!normSel) return null;
    return this.engine.getTextInRange(normSel);
  }

  cut(): string | null {
    if (this._disposed) return null;
    const normSel = this.getNormalizedSelection();
    if (!normSel) return null;
    this.maybeResetMaxLineWidth(normSel.startLine !== normSel.endLine);
    const text = this.engine.getTextInRange(normSel);
    this.engine.deleteText(normSel);
    this.invalidateLineCache();
    this.setCursorTrusted(normSel.startLine, normSel.startColumn);
    this.resetSyntaxRefreshPolling();
    this.clearOSBuffer?.();
    this.invalidateContentChanged();
    this.notifyContentChanged();
    return text;
  }

  paste(text: string) {
    if (this._disposed) return;
    const normalized = this.normalizeNewlines(text);
    const normSel = this.getNormalizedSelection();
    this.maybeResetMaxLineWidth(true);
    let newPos;
    if (normSel) {
      newPos = this.engine.replaceText(normSel, normalized);
    } else if (this.selection) {
      newPos = this.engine.insertText(this.selection.startLine, this.selection.startColumn, normalized);
    } else {
      newPos = this.engine.insertText(this.cursorLine, this.cursorColumn, normalized);
    }
    this.invalidateLineCache();
    this.setCursorTrusted(newPos.line, newPos.column);
    this.floatingMenuVisible = false;
    this.resetSyntaxRefreshPolling();
    this.clearOSBuffer?.();
    this.scrollToCursor();
    this.invalidateContentChanged();
    this.notifyContentChanged();
  }

  undo() {
    if (this._disposed) return;
    const pos = this.engine.undo();
    if (!pos) return; // nothing to undo
    this.maybeResetMaxLineWidth(true);
    this.invalidateLineCache();
    this.setCursorTrusted(pos.line, pos.column);
    this.resetSyntaxRefreshPolling();
    this.clearOSBuffer?.();
    this.scrollToCursor(true);
    this.invalidateContentChanged();
    this.notifyContentChanged();
  }

  redo() {
    if (this._disposed) return;
    const pos = this.engine.redo();
    if (!pos) return; // nothing to redo
    this.maybeResetMaxLineWidth(true);
    this.invalidateLineCache();
    this.setCursorTrusted(pos.line, pos.column);
    this.resetSyntaxRefreshPolling();
    this.clearOSBuffer?.();
    this.scrollToCursor(true);
    this.invalidateContentChanged();
    this.notifyContentChanged();
  }

  private clampAndSnapColumn(line: number, col: number): number {
    const lineLen = this.engine.getLineLength(line);
    const clamped = Math.max(0, Math.min(col, lineLen));
    if (clamped === 0 || clamped === lineLen) return clamped;
    const slice = this.getLineSliceAround(line, clamped, 32);
    return slice.startCol + snapToGraphemeBoundary(slice.text, clamped - slice.startCol);
  }

  indent() {
    if (this._disposed) return;
    const normSel = this.getNormalizedSelection();
    const indentStr = this.engine.insertSpaces
      ? " ".repeat(Math.max(1, Math.floor(this.engine.tabSize)))
      : "\t";
    this.maybeResetMaxLineWidth(Boolean(normSel && normSel.startLine !== normSel.endLine));
    if (normSel && normSel.startLine !== normSel.endLine) {
      const sel = this.selection!;
      const beforeStartLen = this.engine.getLineLength(sel.startLine);
      const beforeEndLen = this.engine.getLineLength(sel.endLine);
      const beforeCursorLen = this.engine.getLineLength(this.cursorLine);
      this.engine.indentLines(normSel.startLine, normSel.endLine);
      this.invalidateLineCache();
      // Keep the multi-line selection so Tab can be pressed repeatedly.
      // Column 0 stays 0 so whole-line selections stay whole-line.
      const shift = (line: number, c: number, beforeLen: number) => {
        if (c === 0) return 0;
        const delta = Math.max(0, this.engine.getLineLength(line) - beforeLen);
        return this.clampAndSnapColumn(line, c + delta);
      };
      this.selection = {
        startLine: sel.startLine,
        startColumn: shift(sel.startLine, sel.startColumn, beforeStartLen),
        endLine: sel.endLine,
        endColumn: shift(sel.endLine, sel.endColumn, beforeEndLen),
      };
      this.cursorColumn = shift(this.cursorLine, this.cursorColumn, beforeCursorLen);
    } else {
      if (normSel) {
        const newPos = this.engine.replaceText(normSel, indentStr);
        this.invalidateLineCache();
        this.setCursorTrusted(newPos.line, newPos.column);
      } else {
        const newPos = this.engine.insertText(this.cursorLine, this.cursorColumn, indentStr);
        this.invalidateLineCache();
        this.setCursorTrusted(newPos.line, newPos.column);
      }
    }
    this.resetSyntaxRefreshPolling();
    this.resetBlink();
    this.clearOSBuffer?.();
    this.scrollToCursor();
    this.invalidateContentChanged();
    this.notifyContentChanged();
  }

  /** How many leading columns outdentLine() would remove from this line. */
  private removableIndent(line: number): number {
    const lineLen = this.engine.getLineLength(line);
    if (lineLen === 0) return 0;
    const maxProbe = Math.max(1, Math.floor(this.engine.tabSize));
    const prefix = this.engine.getTextInRange({
      startLine: line,
      startColumn: 0,
      endLine: line,
      endColumn: Math.min(lineLen, maxProbe),
    });
    if (prefix.startsWith("\t")) return 1;
    let n = 0;
    while (n < prefix.length && prefix[n] === " ") n++;
    return n;
  }

  outdent() {
    if (this._disposed) return;
    const normSel = this.getNormalizedSelection();
    if (normSel && normSel.startLine !== normSel.endLine) {
      this.maybeResetMaxLineWidth(true);
      const sel = this.selection!;
      // Compute removed indent per line BEFORE mutating text, then clamp/snap after mutation.
      const cutStart = this.removableIndent(sel.startLine);
      const cutEnd = this.removableIndent(sel.endLine);
      const cutCursor = this.removableIndent(this.cursorLine);
      this.engine.outdentLines(normSel.startLine, normSel.endLine);
      this.invalidateLineCache();
      this.selection = {
        startLine: sel.startLine,
        startColumn: this.clampAndSnapColumn(sel.startLine, Math.max(0, sel.startColumn - cutStart)),
        endLine: sel.endLine,
        endColumn: this.clampAndSnapColumn(sel.endLine, Math.max(0, sel.endColumn - cutEnd)),
      };
      this.cursorColumn = this.clampAndSnapColumn(this.cursorLine, Math.max(0, this.cursorColumn - cutCursor));
    } else {
      this.maybeResetMaxLineWidth(false);
      const removed = this.removableIndent(this.cursorLine);
      if (removed > 0) {
        this.engine.outdentLine(this.cursorLine);
        this.invalidateLineCache();
      }
      const nextCol = this.clampAndSnapColumn(this.cursorLine, Math.max(0, this.cursorColumn - removed));
      this.setCursorTrusted(this.cursorLine, nextCol);
    }
    this.resetSyntaxRefreshPolling();
    this.resetBlink();
    this.clearOSBuffer?.();
    this.scrollToCursor();
    this.invalidateContentChanged();
    this.notifyContentChanged();
  }

  /**
   * Delete the character before the cursor (backspace).
   */
  backspace(count: number = 1) {
    if (this._disposed) return;
    const normSel = this.getNormalizedSelection();
    if (normSel) {
      this.maybeResetMaxLineWidth(normSel.startLine !== normSel.endLine);
      this.engine.deleteText(normSel);
      this.invalidateLineCache();
      this.setCursorTrusted(normSel.startLine, normSel.startColumn);
      this.holdSyntaxDuringDeletionBurst();
      this.scrollToCursor();
      this.invalidateContentChanged();
      this.notifyContentChanged();
      return;
    }

    if (this.cursorColumn === 0 && this.cursorLine === 1) return;

    if (count === 1) {
      let deleteLine: number;
      let deleteColStart: number;

      if (this.cursorColumn > 0) {
        deleteLine = this.cursorLine;
        const slice = this.getLineSliceAround(this.cursorLine, this.cursorColumn, 32);
        deleteColStart = slice.startCol + prevGraphemeColumn(slice.text, this.cursorColumn - slice.startCol);
      } else {
        deleteLine = this.cursorLine - 1;
        deleteColStart = this.engine.getLineLength(deleteLine);
      }

      this.maybeResetMaxLineWidth(deleteLine !== this.cursorLine);
      this.engine.deleteText({
        startLine: deleteLine,
        startColumn: deleteColStart,
        endLine: this.cursorLine,
        endColumn: this.cursorColumn,
      });
      this.invalidateLineCache();
      this.setCursorTrusted(deleteLine, deleteColStart);
    } else {
      let line = this.cursorLine;
      let col = this.cursorColumn;
      let remaining = count;
      while (remaining > 0 && (line > 1 || col > 0)) {
        if (col === 0) {
          line--;
          col = this.engine.getLineLength(line);
          remaining -= 1;
          continue;
        }
        const take = Math.min(col, remaining);
        col -= take;
        remaining -= take;
      }
      const slice = this.getLineSliceAround(line, col, 32);
      col = slice.startCol + snapToGraphemeBoundary(slice.text, col - slice.startCol);

      this.maybeResetMaxLineWidth(line !== this.cursorLine);
      this.engine.deleteText({
        startLine: line,
        startColumn: col,
        endLine: this.cursorLine,
        endColumn: this.cursorColumn,
      });
      this.invalidateLineCache();
      this.setCursorTrusted(line, col);
    }

    this.holdSyntaxDuringDeletionBurst();
    this.scrollToCursor();
    this.invalidateContentChanged();
    this.notifyContentChanged();
  }

  /**
   * Delete the character after the cursor (forward delete).
   */
  deleteForward() {
    if (this._disposed) return;
    const normSel = this.getNormalizedSelection();
    if (normSel) {
      this.maybeResetMaxLineWidth(normSel.startLine !== normSel.endLine);
      this.engine.deleteText(normSel);
      this.invalidateLineCache();
      this.setCursorTrusted(normSel.startLine, normSel.startColumn);
      this.resetSyntaxRefreshPolling();
      this.clearOSBuffer?.();
      this.scrollToCursor();
      this.invalidateContentChanged();
      this.notifyContentChanged();
      return;
    }

    const lineCount = this.lineCount;
    const lineLen = this.engine.getLineLength(this.cursorLine);

    if (this.cursorColumn >= lineLen && this.cursorLine >= lineCount) return;

    let endLine: number;
    let endCol: number;

    if (this.cursorColumn < lineLen) {
      endLine = this.cursorLine;
      const slice = this.getLineSliceAround(this.cursorLine, this.cursorColumn, 32);
      endCol = slice.startCol + nextGraphemeColumn(slice.text, this.cursorColumn - slice.startCol);
    } else {
      endLine = this.cursorLine + 1;
      endCol = 0;
    }

    this.maybeResetMaxLineWidth(endLine !== this.cursorLine);
    this.engine.deleteText({
      startLine: this.cursorLine,
      startColumn: this.cursorColumn,
      endLine,
      endColumn: endCol,
    });
    this.invalidateLineCache();

    this.resetSyntaxRefreshPolling();
    this.resetBlink();
    this.clearOSBuffer?.();
    this.scrollToCursor();
    this.invalidateContentChanged();
    this.notifyContentChanged();
  }

  /**
   * Insert a newline at the current cursor position.
   */
  insertNewline() {
    this.insertAtCursor(this.engine.lineEnding === "crlf" ? "\r\n" : "\n");
  }

  // ── Cursor Movement ──────────────────────────────────────────────────────

  /**
   * Fast-path cursor assignment for positions already validated by C++ edit methods.
   * Avoids redundant clampPosition() and getLine() JSI round-trips.
   */
  private setCursorTrusted(line: number, column: number, keepSelection = false) {
    this.cursorLine = line;
    this.cursorColumn = column;
    if (!keepSelection) {
      this.selection = null;
    }
    this.resetBlink();
  }

  setCursor(line: number, column: number, keepSelection = false) {
    if (this._disposed) return;
    const clamped = this.engine.clampPosition(line, column);
    this.cursorLine = clamped.line;
    const slice = this.getLineSliceAround(clamped.line, clamped.column, 32);
    this.cursorColumn = slice.startCol + snapToGraphemeBoundary(slice.text, clamped.column - slice.startCol);
    if (!keepSelection) {
      this.selection = null;
    }
    this.resetBlink();
  }

  /** Move up to `limit` graphemes left within one line using one line load. */
  private stepCursorLeftOnLine(limit: number, knownLineLen: number | null = null): number {
    if (limit <= 0 || this.cursorColumn <= 0) return 0;
    const lineNum = this.cursorLine;
    const lineLen =
      knownLineLen ??
      (this._cachedLineNum === lineNum
        ? this._cachedLineText.length
        : this.engine.getLineLength(lineNum));

    if (lineLen <= LONG_LINE_THRESHOLD) {
      const lineText = this.getLineCached(lineNum);
      let column = Math.min(this.cursorColumn, lineText.length);
      let moved = 0;
      while (moved < limit && column > 0) {
        column = prevGraphemeColumn(lineText, column);
        moved += 1;
      }
      this.cursorColumn = column;
      return moved;
    }

    let moved = 0;
    while (moved < limit && this.cursorColumn > 0) {
      const slice = this.getLineSliceAround(lineNum, this.cursorColumn, 64);
      let local = Math.min(slice.text.length, Math.max(0, this.cursorColumn - slice.startCol));
      let sliceMoved = 0;
      while (sliceMoved < limit - moved && local > 0) {
        local = prevGraphemeColumn(slice.text, local);
        sliceMoved += 1;
      }
      const newColumn = slice.startCol + local;
      if (sliceMoved > 0 && newColumn < this.cursorColumn) {
        this.cursorColumn = newColumn;
        moved += sliceMoved;
      } else {
        // Guarantee progress if a slice boundary landed inside a grapheme.
        this.cursorColumn = Math.max(0, this.cursorColumn - 1);
        moved += 1;
      }
    }
    return moved;
  }

  /** Move up to `limit` graphemes right within one line using one line load. */
  private stepCursorRightOnLine(lineLen: number, limit: number): number {
    if (limit <= 0 || this.cursorColumn >= lineLen) return 0;
    const lineNum = this.cursorLine;

    if (lineLen <= LONG_LINE_THRESHOLD) {
      const lineText = this.getLineCached(lineNum);
      let column = Math.min(this.cursorColumn, lineText.length);
      let moved = 0;
      while (moved < limit && column < lineText.length) {
        column = nextGraphemeColumn(lineText, column);
        moved += 1;
      }
      this.cursorColumn = column;
      return moved;
    }

    let moved = 0;
    while (moved < limit && this.cursorColumn < lineLen) {
      const slice = this.getLineSliceAround(lineNum, this.cursorColumn, 64);
      let local = Math.min(slice.text.length, Math.max(0, this.cursorColumn - slice.startCol));
      let sliceMoved = 0;
      while (sliceMoved < limit - moved && local < slice.text.length) {
        local = nextGraphemeColumn(slice.text, local);
        sliceMoved += 1;
      }
      const newColumn = Math.min(lineLen, slice.startCol + local);
      if (sliceMoved > 0 && newColumn > this.cursorColumn) {
        this.cursorColumn = newColumn;
        moved += sliceMoved;
      } else {
        // Guarantee progress if a slice boundary landed inside a grapheme.
        this.cursorColumn = Math.min(lineLen, this.cursorColumn + 1);
        moved += 1;
      }
    }
    return moved;
  }

  moveCursorHorizontal(steps: number, skipClearOSBuffer = false) {
    if (this._disposed || steps === 0) return;
    this.selection = null;
    if (steps < 0) {
      let remaining = -steps;
      let lineLen: number | null = null;
      while (remaining > 0) {
        if (this.cursorColumn > 0) {
          const moved = this.stepCursorLeftOnLine(remaining, lineLen);
          if (moved === 0) break;
          remaining -= moved;
          lineLen = null;
        } else if (this.cursorLine > 1) {
          this.cursorLine--;
          lineLen = this.engine.getLineLength(this.cursorLine);
          this.cursorColumn = lineLen;
          remaining -= 1;
        } else {
          break;
        }
      }
    } else {
      let remaining = steps;
      const totalLines = this.lineCount;
      let lineLen =
        this._cachedLineNum === this.cursorLine
          ? this._cachedLineText.length
          : this.engine.getLineLength(this.cursorLine);
      while (remaining > 0) {
        if (this.cursorColumn < lineLen) {
          const moved = this.stepCursorRightOnLine(lineLen, remaining);
          if (moved === 0) break;
          remaining -= moved;
        } else if (this.cursorLine < totalLines) {
          this.cursorLine++;
          this.cursorColumn = 0;
          remaining -= 1;
          lineLen =
            this._cachedLineNum === this.cursorLine
              ? this._cachedLineText.length
              : this.engine.getLineLength(this.cursorLine);
        } else {
          break;
        }
      }
    }
    this.resetBlink();
    if (!skipClearOSBuffer) this.clearOSBuffer?.();
    this.scrollToCursor();
    this.invalidate();
  }

  moveCursorLeft(skipClearOSBuffer = false) {
    this.moveCursorHorizontal(-1, skipClearOSBuffer);
  }

  moveCursorRight(skipClearOSBuffer = false) {
    this.moveCursorHorizontal(1, skipClearOSBuffer);
  }

  private moveCursorVertical(delta: -1 | 1) {
    if (this._disposed) return;
    this.selection = null;
    const canMove = delta < 0 ? this.cursorLine > 1 : this.cursorLine < this.lineCount;
    if (canMove) {
      const targetVisual = this.getVisualColumn(this.cursorLine, this.cursorColumn);
      this.cursorLine += delta;
      const lineLen = this.engine.getLineLength(this.cursorLine);
      if (lineLen > LONG_LINE_THRESHOLD) {
        this.cursorColumn = this.clampAndSnapColumn(this.cursorLine, Math.round(targetVisual));
      } else {
        const lineText = this.getLineCached(this.cursorLine);
        const mappedCol = cellsToColumn(lineText, targetVisual, TAB_SIZE);
        this.cursorColumn = snapToGraphemeBoundary(lineText, Math.min(mappedCol, lineLen));
      }
    }
    this.resetBlink();
    this.clearOSBuffer?.();
    this.scrollToCursor();
    this.invalidate();
  }

  moveCursorUp() {
    this.moveCursorVertical(-1);
  }

  moveCursorDown() {
    this.moveCursorVertical(1);
  }

  // ── Scroll ───────────────────────────────────────────────────────────────

  setViewport(width: number, height: number) {
    this.viewport = { width, height };
    this.updateMaxScrollShared();
  }

  /** Pull the vertical scroll offset inside the current viewport bounds. */
  clampScrollOffsetY() {
    const current = this.scrollOffset;
    const y = Math.max(0, Math.min(this.maxScrollY, current.y));
    if (y !== current.y) {
      this.scrollOffset = { x: current.x, y };
    }
  }

  setKeyboardMetrics(visible: boolean, height: number = 0) {
    this.isKeyboardVisible = visible;
    this.keyboardHeight = visible ? height : 0;
  }

  get maxScrollY(): number {
    const visibleHeight = Math.max(1, this.viewport.height - this.keyboardHeight);
    const scrollableHeight = this.totalContentHeight + (visibleHeight / 2) + this.keyboardHeight; 
    return Math.max(0, scrollableHeight - this.viewport.height);
  }

  // ── Momentum Scrolling ──
  private _momentumAnimId: number | null = null;

  isMomentumScrolling(): boolean {
    return this._momentumAnimId !== null;
  }

  /**
   * Scroll position to base decisions on. Shortly after we commanded a scroll we trust our own
   * target (reading an animating shared value from JS is stale/laggy); otherwise the live value.
   */
  private getScrollBase(): { x: number; y: number } {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (now < this._scrollTargetUntil) {
      return { x: this._scrollTargetX, y: this._scrollTargetY };
    }
    return this.scrollOffset;
  }

  clearScrollTarget() {
    this._scrollTargetUntil = 0;
  }

  stopMomentumScroll() {
    this._scrollTargetUntil = 0;
    if (this._scrollXShared) cancelAnimation(this._scrollXShared);
    if (this._scrollYShared) cancelAnimation(this._scrollYShared);
    if (this._momentumAnimId !== null) {
      cancelAnimationFrame(this._momentumAnimId);
      this._momentumAnimId = null;
      this.invalidate(); // Re-render UI (e.g. show floating menu)
    }
  }

  animateScrollTo(targetX: number, targetY: number) {
    if (this._disposed) return;
    this.stopMomentumScroll();

    // Clamp targets
    const finalX = Math.max(0, Math.min(this.maxScrollX, targetX));
    const finalY = Math.max(0, Math.min(this.maxScrollY, targetY));

    if (this._scrollXShared && this._scrollYShared) {
      const SNAP_DISTANCE = 160; // px: below this we jump instantly, above it we animate
      const base = this.getScrollBase();
      const animateX = Math.abs(base.x - finalX) > SNAP_DISTANCE;
      const animateY = Math.abs(base.y - finalY) > SNAP_DISTANCE;
      const onSettled = this._onProgrammaticScrollEnd;

      this._scrollXShared.value = animateX
        ? withTiming(finalX, { duration: 180 }, (finished) => {
            "worklet";
            if (finished && !animateY && onSettled) {
              runOnJS(onSettled)();
            }
          })
        : finalX;
      this._scrollYShared.value = animateY
        ? withTiming(finalY, { duration: 180 }, (finished) => {
            "worklet";
            if (finished && onSettled) {
              runOnJS(onSettled)();
            }
          })
        : finalY;

      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      this._scrollTargetX = finalX;
      this._scrollTargetY = finalY;
      this._scrollTargetUntil = now + (animateX || animateY ? 220 : 100);
      return;
    }

    if (Math.abs(this.scrollOffset.x - finalX) < 1 && Math.abs(this.scrollOffset.y - finalY) < 1) {
      this.scrollOffset = { x: finalX, y: finalY };
      return;
    }

    const durationMs = 200;
    const startX = this.scrollOffset.x;
    const startY = this.scrollOffset.y;
    const startTime = typeof performance !== "undefined" ? performance.now() : Date.now();
    
    const tick = () => {
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      const elapsed = now - startTime;
      let progress = elapsed / durationMs;
      
      if (progress >= 1) {
        this.scrollOffset = { x: finalX, y: finalY };
        this._momentumAnimId = null;
        this.invalidate();
        return;
      }
      
      // easeOutCubic
      const ease = 1 - Math.pow(1 - progress, 3);
      this.scrollOffset = {
        x: startX + (finalX - startX) * ease,
        y: startY + (finalY - startY) * ease,
      };
      
      this.invalidate();
      this._momentumAnimId = requestAnimationFrame(tick);
    };
    
    this._momentumAnimId = requestAnimationFrame(tick);
  }

  /**
   * Update scroll offset (e.g. from a pan gesture).
   * Clamps to valid bounds.
   */
  scrollBy(dx: number, dy: number) {
    this.scrollOffset = {
      x: Math.max(0, Math.min(this.maxScrollX, this.scrollOffset.x + dx)),
      y: Math.max(0, Math.min(this.maxScrollY, this.scrollOffset.y + dy)),
    };
    this.invalidate();
    this.notifyViewStateChanged();
  }

  scrollTo(y: number) {
    this.scrollOffset = {
      x: Math.max(0, Math.min(this.maxScrollX, this.scrollOffset.x)),
      y: Math.max(0, Math.min(this.maxScrollY, y)),
    };
    this.invalidate();
    this.notifyViewStateChanged();
  }

  // ── Viewport / Virtualisation helpers ────────────────────────────────────

  /** Total height of all content lines in px. */
  get totalContentHeight(): number {
    return (
      this.lineCount * EDITOR_THEME.lineHeight +
      EDITOR_THEME.contentPaddingTop * 2
    );
  }

  getWindowedRange(overscanLines: number = 15, overrideScrollY?: number): VisibleRange {
    const { lineHeight, contentPaddingTop } = EDITOR_THEME;
    const lineCount = this.lineCount;
    const sy = overrideScrollY ?? this.scrollOffset.y;

    const firstVisible = Math.max(
      1,
      Math.floor((sy - contentPaddingTop) / lineHeight) + 1,
    );
    const visibleLines = Math.ceil(this.viewport.height / lineHeight) + 1;

    const firstLine = Math.max(1, firstVisible - overscanLines);
    const lastLine = Math.min(lineCount, firstVisible + visibleLines + overscanLines);

    return { firstLine, lastLine };
  }

  /**
   * Get the absolute Y position (in document coordinates) for a 1-based line number.
   * Does NOT subtract the scroll offset.
   */
  getLineY(line: number): number {
    return (
      EDITOR_THEME.contentPaddingTop +
      (line - 1) * EDITOR_THEME.lineHeight
    );
  }

  getVisualColumn(line: number, column: number): number {
    const lineLen = this._cachedLineNum === line
      ? this._cachedLineText.length
      : this.engine.getLineLength(line);
    if (lineLen > LONG_LINE_THRESHOLD) {
      return Math.min(column, lineLen);
    }
    const rawLine = this.getLineCached(line);
    return columnToCells(rawLine, column, TAB_SIZE);
  }

  /**
   * Compute the cursor X offset for the current column.
   * Uses character width (monospace font → all chars same width).
   */
  getCursorX(): number {
    const visualCol = this.getVisualColumn(this.cursorLine, this.cursorColumn);
    return (
      this.gutterWidth +
      EDITOR_THEME.contentPaddingLeft +
      visualCol * this.charWidth -
      this.scrollOffset.x
    );
  }

  /**
   * Compute the cursor Y offset for the current line.
   */
  getCursorY(): number {
    return this.getLineY(this.cursorLine);
  }

  /** Widest rendered line so far, in monospace cells (an emoji counts as ~2). */
  maxRenderedLineLength = 0;
  maxRenderedLineNum = 0;

  get maxScrollX(): number {
    if (this.charWidth === 0 || this.viewport.width === 0) return 0;
    const contentAreaWidth = this.viewport.width - this.gutterWidth - EDITOR_THEME.contentPaddingLeft;
    const maxContentWidth = this.maxRenderedLineLength * this.charWidth;
    // Allow scrolling up to the longest known line, plus a 100px comfort buffer
    return Math.max(0, maxContentWidth - contentAreaWidth + 100);
  }

  // ── Tap-to-place-cursor ──────────────────────────────────────────────────

  getCursorXFor(column: number, line: number = this.cursorLine): number {
    const visualCol = this.getVisualColumn(line, column);
    return (
      this.gutterWidth +
      EDITOR_THEME.contentPaddingLeft +
      visualCol * this.charWidth -
      this.scrollOffset.x
    );
  }

  getHandleAt(canvasX: number, canvasY: number): 'start' | 'end' | null {
    if (!this.selection) return null;
    
    // Check start handle
    const startX = this.getCursorXFor(this.selection.startColumn, this.selection.startLine);
    const startY = this.getLineY(this.selection.startLine) - this.scrollOffset.y + EDITOR_THEME.lineHeight + 15; // Center of teardrop
    const distStart = Math.hypot(canvasX - startX, canvasY - startY);
    
    // Check end handle
    const endX = this.getCursorXFor(this.selection.endColumn, this.selection.endLine);
    const endY = this.getLineY(this.selection.endLine) - this.scrollOffset.y + EDITOR_THEME.lineHeight + 15;
    const distEnd = Math.hypot(canvasX - endX, canvasY - endY);
    
    const HIT_RADIUS = 45; // very generous touch target
    
    // Return whichever is closer, if within radius
    if (distStart < HIT_RADIUS && distStart <= distEnd) return 'start';
    if (distEnd < HIT_RADIUS) return 'end';
    
    return null;
  }

  handleHandleDrag(canvasX: number, canvasY: number) {
    if (!this.selection || !this.activeHandle) return;
    
    // Offset canvasY by the circle's vertical distance so dragging the handle doesn't jump down a line
    const pos = this.getLineColumn(canvasX, canvasY - EDITOR_THEME.lineHeight - 15, false);
    
    const isZeroWidth = this.selection.startLine === this.selection.endLine && this.selection.startColumn === this.selection.endColumn;

    // PERF: Skip object creation if position hasn't logically changed
    if (this.activeHandle === 'start' || isZeroWidth) {
        if (this.selection.startLine === pos.line && this.selection.startColumn === pos.column) return;
    } else {
        if (this.selection.endLine === pos.line && this.selection.endColumn === pos.column) return;
    }

    let newSelection = { ...this.selection };
    
    if (isZeroWidth) {
        newSelection.startLine = pos.line;
        newSelection.startColumn = pos.column;
        newSelection.endLine = pos.line;
        newSelection.endColumn = pos.column;
    } else if (this.activeHandle === 'start') {
        newSelection.startLine = pos.line;
        newSelection.startColumn = pos.column;
    } else {
        newSelection.endLine = pos.line;
        newSelection.endColumn = pos.column;
    }

    if (
      !isZeroWidth &&
      (newSelection.startLine > newSelection.endLine ||
        (newSelection.startLine === newSelection.endLine && newSelection.startColumn > newSelection.endColumn))
    ) {
      newSelection = {
        startLine: newSelection.endLine,
        startColumn: newSelection.endColumn,
        endLine: newSelection.startLine,
        endColumn: newSelection.startColumn,
      };
      this.activeHandle = this.activeHandle === 'start' ? 'end' : 'start';
    }
    
    this.selection = newSelection;
    this.setCursor(pos.line, pos.column, true);
    this.scrollToCursor(false, true);
    this.invalidate();
  }

  getLineColumn(canvasX: number, canvasY: number, snapToEdges = true): { line: number; column: number } {
    if (this.charWidth === 0) return { line: 1, column: 0 };

    const { lineHeight, contentPaddingTop, contentPaddingLeft } = EDITOR_THEME;
    const totalLines = this.lineCount;

    const absY = canvasY + this.scrollOffset.y - contentPaddingTop;
    const rawLine = Math.floor(absY / lineHeight) + 1;
    const line = Math.max(1, Math.min(totalLines, rawLine));

    const contentX = canvasX - this.gutterWidth - contentPaddingLeft + this.scrollOffset.x;
    const cellPos = Math.max(0, contentX / this.charWidth);

    const lineLen = this._cachedLineNum === line
      ? this._cachedLineText.length
      : this.engine.getLineLength(line);

    let col: number;
    if (lineLen > LONG_LINE_THRESHOLD) {
      const approxCol = Math.min(lineLen, Math.round(cellPos));
      const slice = this.getLineSliceAround(line, approxCol, 32);
      col = slice.startCol + snapToGraphemeBoundary(slice.text, approxCol - slice.startCol);
    } else {
      const lineText = this.getLineCached(line);
      col = cellsToColumn(lineText, cellPos, TAB_SIZE);
    }

    if (snapToEdges) {
      if (rawLine > totalLines) {
        col = lineLen;
      } else if (rawLine < 1) {
        col = 0;
      } else {
        col = Math.min(col, lineLen);
      }
    } else {
      col = Math.min(col, lineLen);
    }

    return { line, column: col };
  }

  isPositionInSelection(line: number, column: number): boolean {
    if (!this.selection) return false;
    if (this.selection.startLine === this.selection.endLine && this.selection.startColumn === this.selection.endColumn) {
      return line === this.selection.startLine && column === this.selection.startColumn;
    }
    const sel = this.getNormalizedSelection();
    if (!sel) return false;
    
    if (line < sel.startLine || line > sel.endLine) return false;
    if (line === sel.startLine && column < sel.startColumn) return false;
    if (line === sel.endLine && column > sel.endColumn) return false;
    return true;
  }

  isPointInFloatingMenu(canvasX: number, canvasY: number): boolean {
    const bounds = this.getFloatingMenuBounds();
    if (!bounds) return false;
    const { x, y, width, height } = bounds;
    return canvasX >= x - 10 && canvasX <= x + width + 10 && 
           canvasY >= y - 10 && canvasY <= y + height + 10;
  }

  /**
   * Given a tap in canvas coordinates, move the cursor to the
   * nearest line/column.
   */
  handleTap(canvasX: number, canvasY: number) {
    this.stopMomentumScroll();

    const handle = this.getHandleAt(canvasX, canvasY);
    if (handle) {
      this.floatingMenuVisible = true;
      this.invalidate();
      return;
    }

    const pos = this.getLineColumn(canvasX, canvasY);

    if (this.isPositionInSelection(pos.line, pos.column)) {
      const isZeroWidth = this.selection!.startLine === this.selection!.endLine && 
                          this.selection!.startColumn === this.selection!.endColumn;
      
      if (isZeroWidth) {
        // Tapping the single cursor toggles the paste menu
        this.floatingMenuVisible = !this.floatingMenuVisible;
        this.invalidate();
        return;
      }
      // If it's a range selection, we intentionally fall through to clear the selection 
      // and place the normal blinking cursor where the user tapped.
    }

    // If they tapped exactly on the blinking cursor, convert it to a 0-width selection
    // so the teardrop appears and stops blinking. Do not show menu yet.
    if (!this.selection && pos.line === this.cursorLine && pos.column === this.cursorColumn) {
      this.selection = { startLine: pos.line, startColumn: pos.column, endLine: pos.line, endColumn: pos.column };
      this.floatingMenuVisible = false; // user must tap drop again to show menu
      this.invalidate();
      return;
    }

    this.selection = null;
    this.activeHandle = null;
    this._initialWordSelection = null;
    this.floatingMenuVisible = true;
    this.setCursor(pos.line, pos.column);
    
    // Crucial: if they tapped in the empty void to the right, the column clamped.
    // We MUST snap the viewport back to the actual text so they don't get lost!
    this.scrollToCursor(false, true);
    this.invalidate();
  }

  handleWordSelection(canvasX: number, canvasY: number) {
    this.stopMomentumScroll();
    this.floatingMenuVisible = true;
    const pos = this.getLineColumn(canvasX, canvasY);
    const wordRange = this.engine.getWordRangeAtPosition(pos.line, pos.column);

    if (wordRange.startLine === wordRange.endLine && wordRange.startColumn === wordRange.endColumn) {
      this.selection = {
        startLine: pos.line,
        startColumn: pos.column,
        endLine: pos.line,
        endColumn: pos.column,
      };
      this.setCursor(pos.line, pos.column, true);
    } else {
      this.selection = { ...wordRange };
      this.setCursor(wordRange.endLine, wordRange.endColumn, true);
    }

    this.clearOSBuffer?.();
    this.scrollToCursor(false, true);
    this.invalidate();
  }

  selectAll() {
    this.stopMomentumScroll();
    const lineCount = this.engine.lineCount;
    if (lineCount === 0) return;
    
    const lastLineLength = this.engine.getLineLength(lineCount);
    this.selection = {
      startLine: 1,
      startColumn: 0,
      endLine: lineCount,
      endColumn: lastLineLength,
    };
    this.floatingMenuVisible = true;
    this.setCursor(lineCount, lastLineLength, true);
    this.clearOSBuffer?.();
    this.scrollToCursor(false, true);
    this.invalidate();
  }

  handleSelectionStart(canvasX: number, canvasY: number) {
    this.stopMomentumScroll();
    this.floatingMenuVisible = true;
    const pos = this.getLineColumn(canvasX, canvasY);
    const wordRange = this.engine.getWordRangeAtPosition(pos.line, pos.column);

    if (wordRange.startLine === wordRange.endLine && wordRange.startColumn === wordRange.endColumn) {
      this._initialWordSelection = null;
      this.selection = {
        startLine: pos.line,
        startColumn: pos.column,
        endLine: pos.line,
        endColumn: pos.column,
      };
    } else {
      this._initialWordSelection = { ...wordRange };
      this.selection = { ...wordRange };
    }
    this.setCursor(pos.line, pos.column, true);
    this.scrollToCursor(false, true);
    this.invalidate();
  }

  handleSelectionUpdate(canvasX: number, canvasY: number) {
    if (!this.selection) return;
    const pos = this.getLineColumn(canvasX, canvasY);
    
    let newStartLine = this.selection.startLine;
    let newStartColumn = this.selection.startColumn;

    if (this._initialWordSelection) {
      const isBefore = pos.line < this._initialWordSelection.startLine || 
                       (pos.line === this._initialWordSelection.startLine && pos.column < this._initialWordSelection.startColumn);
      
      if (isBefore) {
        newStartLine = this._initialWordSelection.endLine;
        newStartColumn = this._initialWordSelection.endColumn;
      } else {
        newStartLine = this._initialWordSelection.startLine;
        newStartColumn = this._initialWordSelection.startColumn;
      }
    }

    // PERF: Prevent unnecessary object creation & React re-renders
    if (newStartLine === this.selection.startLine && 
        newStartColumn === this.selection.startColumn &&
        this.selection.endLine === pos.line && 
        this.selection.endColumn === pos.column) {
      return;
    }

    this.selection = {
      startLine: newStartLine,
      startColumn: newStartColumn,
      endLine: pos.line,
      endColumn: pos.column,
    };
    this.setCursor(pos.line, pos.column, true);
    this.scrollToCursor(false, true);
    this.invalidate();
  }

  handleSelectionEnd() {
    this.isDraggingSelection = false;
    this._initialWordSelection = null;
    if (this.selection) {
      this.selection = this.getNormalizedSelection() ?? this.selection;
    }
    this.clearOSBuffer?.();
    this.invalidate();
  }

  // ── Cursor Position & Blink (UI-Thread Decoupled) ────────────────────────
  getCursorDocPosition(): { docX: number; docY: number; visible: boolean } {
    const hasRangeSelection =
      this.selection !== null &&
      (this.selection.startLine !== this.selection.endLine ||
        this.selection.startColumn !== this.selection.endColumn);
    if (hasRangeSelection) {
      return { docX: 0, docY: 0, visible: false };
    }

    const isZeroWidthSelection = this.selection !== null && !hasRangeSelection;
    if (isZeroWidthSelection) {
      return { docX: 0, docY: 0, visible: false };
    }

    const visualCol = this.getVisualColumn(this.cursorLine, this.cursorColumn);
    const docX =
      this.gutterWidth +
      EDITOR_THEME.contentPaddingLeft +
      visualCol * this.charWidth;
    const docY = this.getLineY(this.cursorLine);

    return { docX, docY, visible: this.charWidth > 0 };
  }

  getHandleDocPositions(): {
    active: boolean;
    startX: number;
    startY: number;
    endX: number;
    endY: number;
  } {
    if (!this.selection || this.charWidth <= 0) {
      return { active: false, startX: 0, startY: 0, endX: 0, endY: 0 };
    }
    const startX =
      this.gutterWidth +
      EDITOR_THEME.contentPaddingLeft +
      this.getVisualColumn(this.selection.startLine, this.selection.startColumn) * this.charWidth;
    const startY =
      this.getLineY(this.selection.startLine) + EDITOR_THEME.lineHeight + 15;
    const endX =
      this.gutterWidth +
      EDITOR_THEME.contentPaddingLeft +
      this.getVisualColumn(this.selection.endLine, this.selection.endColumn) * this.charWidth;
    const endY =
      this.getLineY(this.selection.endLine) + EDITOR_THEME.lineHeight + 15;
    return { active: true, startX, startY, endX, endY };
  }

  getCursorScreenPosition(): { x: number; y: number; visible: boolean } {
    // If there's a range selection, normal cursor is hidden
    const hasRangeSelection =
      this.selection !== null &&
      (this.selection.startLine !== this.selection.endLine ||
        this.selection.startColumn !== this.selection.endColumn);
    if (hasRangeSelection) {
      return { x: 0, y: 0, visible: false };
    }

    // If there's a zero-width selection handle (teardrop), the stationary handle is drawn in Skia
    const isZeroWidthSelection = this.selection !== null && !hasRangeSelection;
    if (isZeroWidthSelection) {
      return { x: 0, y: 0, visible: false };
    }

    const cx = this.getCursorX();
    const cy = this.getCursorY() - this.scrollOffset.y;

    const visible =
      this.charWidth > 0 &&
      cy + EDITOR_THEME.lineHeight >= 0 &&
      cy <= this.viewport.height &&
      cx >= this.gutterWidth &&
      cx <= this.viewport.width;

    return { x: cx, y: cy, visible };
  }

  /** Reset blink to visible (called on every keystroke/movement). */
  private resetBlink() {
    this._onCursorActivity?.();
    this.notifyViewStateChanged();
  }

  // ── Ensure cursor is in viewport ─────────────────────────────────────────

  scrollToCursor(forceCenter: boolean = false, preventTypewriter: boolean = false) {
    if (this._disposed || this.viewport.height === 0) return;

    const base = this.getScrollBase();
    const { lineHeight, contentPaddingTop } = EDITOR_THEME;
    const cursorY = contentPaddingTop + (this.cursorLine - 1) * lineHeight;
    
    // --- Y Scrolling Math ---
    // Treat the top 75% of the visible viewport as the safe area for the
    // cursor. Only scroll vertically once the cursor leaves that area.
    const CURSOR_VIEWPORT_RATIO = 0.75;
    const visibleHeight = Math.max(1, this.viewport.height - this.keyboardHeight);
    const viewTop = base.y;
    const viewBottom = viewTop + visibleHeight * CURSOR_VIEWPORT_RATIO;
    const cursorBottom = cursorY + lineHeight;
    const cursorAboveViewport = cursorY < viewTop;
    const cursorBelowViewport = cursorBottom > viewBottom;
    const cursorOutsideViewport = cursorAboveViewport || cursorBelowViewport;

    let targetY = base.y;
    if (cursorOutsideViewport) {
      // Only apply typewriter centering if keyboard is visible, we are typing
      // (not tapping/dragging), and the cursor has dropped below the safe area.
      const shouldCenter =
        forceCenter ||
        (!preventTypewriter &&
          this.isKeyboardVisible &&
          !this.isDraggingSelection &&
          !this.selection &&
          cursorBelowViewport);

      if (shouldCenter) {
        targetY = cursorY - visibleHeight * EDITOR_THEME.typewriterOffset + lineHeight / 2;
      } else if (cursorAboveViewport) {
        targetY = cursorY;
      } else {
        targetY = cursorBottom - visibleHeight * CURSOR_VIEWPORT_RATIO;
      }
    }

    // --- X Scrolling Math ---
    let targetX = base.x;
    if (this.charWidth > 0) {
      // 10% of the screen width margin means it will auto-scroll when the cursor crosses the 90% mark
      const SCROLL_MARGIN_X = Math.max(20, this.viewport.width * 0.1);
      const visualCol = this.getVisualColumn(this.cursorLine, this.cursorColumn);
      if (visualCol > this.maxRenderedLineLength) {
        this.maxRenderedLineLength = visualCol;
        this.maxRenderedLineNum = this.cursorLine;
        this.updateMaxScrollShared();
      }
      const textXOffset = visualCol * this.charWidth;
      const absoluteCursorX = this.gutterWidth + EDITOR_THEME.contentPaddingLeft + textXOffset;
      
      // Left boundary (prevent scrolling left text under the fixed gutter)
      if (textXOffset - base.x < SCROLL_MARGIN_X) {
        targetX = textXOffset - SCROLL_MARGIN_X;
      } 
      // Right boundary (prevent text going off the right edge)
      else if (absoluteCursorX - base.x > this.viewport.width - SCROLL_MARGIN_X) {
        targetX = absoluteCursorX - this.viewport.width + SCROLL_MARGIN_X;
      }
    }

    // Apply bounds smoothly if it's a large jump, otherwise snap.
    // Actually, animateScrollTo handles small jumps by returning instantly,
    // and smooths out the big typewriter jumps!
    this.animateScrollTo(targetX, targetY);
  }

  // ── Cleanup ──────────────────────────────────────────────────────────────

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this._disposeRequested = false;
    if (this._disposeTimer !== null) {
      clearTimeout(this._disposeTimer);
      this._disposeTimer = null;
    }
    this.stopMomentumScroll();
    this.resetSyntaxRefreshPolling();
    this._invalidate = null;
    this._onCursorActivity = null;
    this._onProgrammaticScrollEnd = null;
    this._onResetScroll = null;
    this._onViewStateChange = null;
    this._onDocumentChange = null;
    this._onContentChange = null;
    this._uiListeners.clear();
    this.engine.dispose();
  }
}

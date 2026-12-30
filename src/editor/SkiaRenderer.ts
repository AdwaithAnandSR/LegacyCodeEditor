import {
  Skia,
  type SkCanvas,
  type SkPicture,
  PaintStyle,
  FontStyle,
  type SkFont,
  type SkPaint,
  type SkPath,
  type SkTypefaceFontProvider,
  type SkParagraph,
  createPicture,
  TextAlign,
} from "@shopify/react-native-skia";
import type { EditorStateManager } from "./EditorStateManager";
import {
  cellsToColumn,
  columnToCells,
  expandTabs,
  lineWidthCells,
  nextGraphemeColumn,
  setEmojiCells,
  EMOJI_CELLS_MAX,
  snapToGraphemeBoundary,
  TAB_SIZE,
  LONG_LINE_THRESHOLD,
} from "./EditorStateManager";
import { EDITOR_THEME } from "./theme";
import type { SyntaxToken } from "editor-engine";

export const HORIZONTAL_OVERSCAN_COLS = 60;
const HORIZONTAL_MIN_WINDOW_COLS = 220;

/**
 * Single-pass O(L + T) tab column adjustment for sorted line tokens.
 */
function adjustTokensForTabs(rawLine: string, tokens: SyntaxToken[]): SyntaxToken[] {
  if (!rawLine.includes("\t") || tokens.length === 0) return tokens;

  const out: SyntaxToken[] = new Array(tokens.length);
  let rawIdx = 0;
  let visCol = 0;
  const len = rawLine.length;

  const advanceTo = (target: number): number => {
    if (target < rawIdx) {
      rawIdx = 0;
      visCol = 0;
    }
    const clamped = Math.min(target, len);
    while (rawIdx < clamped) {
      if (rawLine.charCodeAt(rawIdx) === 9) {
        visCol += TAB_SIZE - (visCol % TAB_SIZE);
      } else {
        visCol += 1;
      }
      rawIdx++;
    }
    return target > len ? visCol + (target - len) : visCol;
  };

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const startCol = advanceTo(t.startColumn);
    const endCol = advanceTo(t.endColumn);
    out[i] = {
      line: t.line,
      startColumn: startCol,
      endColumn: endCol,
      tokenType: t.tokenType,
    };
  }
  return out;
}

function sliceTokensForRange(
  tokens: SyntaxToken[] | undefined,
  rangeStart: number,
  rangeEnd: number,
): SyntaxToken[] | undefined {
  if (!tokens || tokens.length === 0) return undefined;
  let lo = 0;
  let hi = tokens.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (tokens[mid].endColumn <= rangeStart) lo = mid + 1;
    else hi = mid;
  }
  if (lo >= tokens.length || tokens[lo].startColumn >= rangeEnd) return undefined;
  let end = lo;
  while (end < tokens.length && tokens[end].startColumn < rangeEnd) end++;
  return lo === 0 && end === tokens.length ? tokens : tokens.slice(lo, end);
}

function hashLineTokens(tokens: SyntaxToken[] | undefined, safeStart: number): number {
  if (!tokens || tokens.length === 0) return 0;
  let h = 2166136261;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    h = Math.imul(h ^ (t.startColumn - safeStart), 16777619);
    h = Math.imul(h ^ (t.endColumn - safeStart), 16777619);
    const type = t.tokenType;
    for (let j = 0; j < type.length; j++) {
      h = Math.imul(h ^ type.charCodeAt(j), 16777619);
    }
  }
  return (h >>> 0) || 1;
}

// ── Cached Paints & Styles ───────────────────────────────────────────────────

function makePaint(color: string, style: PaintStyle = PaintStyle.Fill): SkPaint {
  const p = Skia.Paint();
  p.setColor(Skia.Color(color));
  p.setStyle(style);
  return p;
}

const PAINTS = {
  background: makePaint(EDITOR_THEME.background),
  gutterBg: makePaint(EDITOR_THEME.gutterBackground),
  gutterBorder: makePaint(EDITOR_THEME.gutterBorder),
  gutterTextActive: makePaint(EDITOR_THEME.lineNumberActiveColor),
  gutterTextInactive: makePaint(EDITOR_THEME.lineNumberColor),
  currentLineHighlight: makePaint(EDITOR_THEME.currentLineHighlight),
  cursor: makePaint(EDITOR_THEME.cursorColor),
  selectionBg: makePaint(EDITOR_THEME.selectionColor),
  handle: makePaint(EDITOR_THEME.handleColor),
};

const LINE_NUMBER_ACTIVE_COLOR = Skia.Color(EDITOR_THEME.lineNumberActiveColor);
const LINE_NUMBER_INACTIVE_COLOR = Skia.Color(EDITOR_THEME.lineNumberColor);

const SYNTAX_SK_COLORS: Record<string, ReturnType<typeof Skia.Color>> = {
  keyword: Skia.Color(EDITOR_THEME.syntaxColors.keyword),
  function: Skia.Color(EDITOR_THEME.syntaxColors.function),
  string: Skia.Color(EDITOR_THEME.syntaxColors.string),
  number: Skia.Color(EDITOR_THEME.syntaxColors.number),
  comment: Skia.Color(EDITOR_THEME.syntaxColors.comment),
  property: Skia.Color(EDITOR_THEME.syntaxColors.property),
  variable: Skia.Color(EDITOR_THEME.syntaxColors.variable),
  default: Skia.Color(EDITOR_THEME.syntaxColors.default),
};

const FONT_FAMILIES = [EDITOR_THEME.fontFamily];

const SYNTAX_TEXT_STYLES: Record<
  string,
  { fontSize: number; fontFamilies: string[]; color: ReturnType<typeof Skia.Color> }
> = {
  keyword: { fontSize: EDITOR_THEME.fontSize, fontFamilies: FONT_FAMILIES, color: SYNTAX_SK_COLORS.keyword },
  function: { fontSize: EDITOR_THEME.fontSize, fontFamilies: FONT_FAMILIES, color: SYNTAX_SK_COLORS.function },
  string: { fontSize: EDITOR_THEME.fontSize, fontFamilies: FONT_FAMILIES, color: SYNTAX_SK_COLORS.string },
  number: { fontSize: EDITOR_THEME.fontSize, fontFamilies: FONT_FAMILIES, color: SYNTAX_SK_COLORS.number },
  comment: { fontSize: EDITOR_THEME.fontSize, fontFamilies: FONT_FAMILIES, color: SYNTAX_SK_COLORS.comment },
  property: { fontSize: EDITOR_THEME.fontSize, fontFamilies: FONT_FAMILIES, color: SYNTAX_SK_COLORS.property },
  variable: { fontSize: EDITOR_THEME.fontSize, fontFamilies: FONT_FAMILIES, color: SYNTAX_SK_COLORS.variable },
  default: { fontSize: EDITOR_THEME.fontSize, fontFamilies: FONT_FAMILIES, color: SYNTAX_SK_COLORS.default },
};

const parsedWaterDropPath = Skia.Path.MakeFromSVGString(
  "M 0 -15 L 7.45 -6.66 A 10 10 0 1 1 -7.45 -6.66 Z",
);
if (!parsedWaterDropPath) throw new Error("Failed to parse WATER_DROP_PATH");
const WATER_DROP_PATH: SkPath = parsedWaterDropPath;

// ── Renderer Resources ──────────────────────────────────────────────────────

export interface SkiaRendererResources {
  fontProvider: SkTypefaceFontProvider;
  charWidth: number;
  baselineOffset: number;
  gutterFont: SkFont | null;
  gutterFontInitialized: boolean;
  lineParagraphCache: Map<string, SkParagraph>;
  lineNumberCache: Map<string, SkParagraph>;
  cachedState: EditorStateManager | null;
  cachedContentPicture: SkPicture | null;
  cachedContentKey: string;
  cachedSelectionPicture: SkPicture | null;
  cachedSelectionKey: string;
  cachedOverlayPicture: SkPicture | null;
  cachedOverlayKey: string;
  cachedGutterPicture: SkPicture | null;
  cachedGutterKey: string;
  cachedWindowLines: FetchedLine[];
  cachedWindowLinesKey: string;
  cachedTokensSource: SyntaxToken[] | null;
  cachedTokensRevision: number;
  cachedTokensFirstLine: number;
  cachedTokensLastLine: number;
  cachedTokensByRow: (SyntaxToken[] | undefined)[];
}

function createGutterFont(fontProvider: SkTypefaceFontProvider): SkFont | null {
  try {
    const typeface = fontProvider.matchFamilyStyle(EDITOR_THEME.fontFamily, FontStyle.Normal);
    if (typeface) {
      return Skia.Font(typeface, EDITOR_THEME.fontSize);
    }
  } catch {
    // Fall back to SkParagraph gutter rendering when SkFont creation fails
  }
  return null;
}

function ensureGutterFont(resources: SkiaRendererResources): SkFont | null {
  if (!resources.gutterFontInitialized) {
    resources.gutterFont = createGutterFont(resources.fontProvider);
    resources.gutterFontInitialized = true;
  }
  return resources.gutterFont;
}

function measureFontMetrics(fontProvider: SkTypefaceFontProvider): {
  charWidth: number;
  baselineOffset: number;
} {
  const para = Skia.ParagraphBuilder.Make(
    { textStyle: SYNTAX_TEXT_STYLES.default },
    fontProvider,
  )
    .addText("M")
    .build();
  para.layout(1e6);
  const charWidth = para.getMinIntrinsicWidth();
  const metrics = para.getLineMetrics();
  const baselineOffset =
    metrics && metrics.length > 0 && Number.isFinite(metrics[0].baseline)
      ? metrics[0].baseline
      : EDITOR_THEME.fontSize * 0.85;
  (para as { dispose?: () => void }).dispose?.();
  return { charWidth, baselineOffset };
}

function measureEmojiCells(fontProvider: SkTypefaceFontProvider, charWidth: number): number {
  if (!(charWidth > 0)) return 2;
  const para = Skia.ParagraphBuilder.Make(
    { textStyle: SYNTAX_TEXT_STYLES.default },
    fontProvider,
  )
    .addText("\u{1F600}")
    .build();
  para.layout(1e6);
  const w = para.getMinIntrinsicWidth();
  (para as { dispose?: () => void }).dispose?.();
  return w / charWidth;
}

export function createRendererResources(
  fontProvider: SkTypefaceFontProvider,
): SkiaRendererResources {
  const { charWidth, baselineOffset } = measureFontMetrics(fontProvider);
  setEmojiCells(measureEmojiCells(fontProvider, charWidth));

  return {
    fontProvider,
    charWidth,
    baselineOffset,
    gutterFont: createGutterFont(fontProvider),
    gutterFontInitialized: true,
    lineParagraphCache: new Map(),
    lineNumberCache: new Map(),
    cachedState: null,
    cachedContentPicture: null,
    cachedContentKey: "",
    cachedSelectionPicture: null,
    cachedSelectionKey: "",
    cachedOverlayPicture: null,
    cachedOverlayKey: "",
    cachedGutterPicture: null,
    cachedGutterKey: "",
    cachedWindowLines: [],
    cachedWindowLinesKey: "",
    cachedTokensSource: null,
    cachedTokensRevision: -1,
    cachedTokensFirstLine: 0,
    cachedTokensLastLine: 0,
    cachedTokensByRow: [],
  };
}

export function disposeRendererResources(resources: SkiaRendererResources | null | undefined): void {
  if (!resources) return;
  for (const para of resources.lineParagraphCache.values()) {
    (para as { dispose?: () => void }).dispose?.();
  }
  resources.lineParagraphCache.clear();

  for (const para of resources.lineNumberCache.values()) {
    (para as { dispose?: () => void }).dispose?.();
  }
  resources.lineNumberCache.clear();

  // Never manually dispose cached pictures here: Reanimated SharedValues on the UI
  // thread may still hold references to them; dropping JS refs lets JSI GC release safely.
  resources.cachedState = null;
  resources.cachedContentPicture = null;
  resources.cachedContentKey = "";
  resources.cachedSelectionPicture = null;
  resources.cachedSelectionKey = "";
  resources.cachedOverlayPicture = null;
  resources.cachedOverlayKey = "";
  resources.cachedGutterPicture = null;
  resources.cachedGutterKey = "";
  resources.cachedWindowLines = [];
  resources.cachedWindowLinesKey = "";
  resources.cachedTokensSource = null;
  resources.cachedTokensRevision = -1;
  resources.cachedTokensByRow = [];

  if (resources.gutterFont) {
    (resources.gutterFont as { dispose?: () => void }).dispose?.();
    resources.gutterFont = null;
  }
  resources.gutterFontInitialized = false;
}

// ── True LRU Paragraph Caches (scoped per renderer lifecycle) ─────────────

const MAX_PARAGRAPH_CACHE = 512;

function lruGet(cache: Map<string, SkParagraph>, key: string): SkParagraph | undefined {
  const existing = cache.get(key);
  if (existing) {
    cache.delete(key);
    cache.set(key, existing);
  }
  return existing;
}

function lruSet(cache: Map<string, SkParagraph>, key: string, para: SkParagraph) {
  cache.set(key, para);
  if (cache.size > MAX_PARAGRAPH_CACHE) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      const oldest = cache.get(oldestKey);
      cache.delete(oldestKey);
      (oldest as { dispose?: () => void } | undefined)?.dispose?.();
    }
  }
}

function getCachedLineParagraph(
  resources: SkiaRendererResources,
  text: string,
  tokens?: SyntaxToken[],
  safeStart: number = 0,
): SkParagraph {
  const tokenHash = hashLineTokens(tokens, safeStart);
  const cacheKey = tokenHash === 0 ? `0:${text}` : `${tokenHash}:${text}`;

  const existing = lruGet(resources.lineParagraphCache, cacheKey);
  if (existing) return existing;

  const builder = Skia.ParagraphBuilder.Make(
    { textStyle: SYNTAX_TEXT_STYLES.default },
    resources.fontProvider,
  );

  if (!text) {
    builder.addText(" ");
  } else if (!tokens || tokens.length === 0) {
    builder.addText(text);
  } else {
    let currentIdx = 0;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      const tStart = Math.max(currentIdx, token.startColumn - safeStart);
      const tEnd = Math.min(text.length, token.endColumn - safeStart);

      if (tEnd <= tStart || tStart >= text.length) continue;

      if (tStart > currentIdx) {
        builder.addText(text.substring(currentIdx, tStart));
      }

      const style = SYNTAX_TEXT_STYLES[token.tokenType] ?? SYNTAX_TEXT_STYLES.default;
      builder.pushStyle(style);
      builder.addText(text.substring(tStart, tEnd));
      builder.pop();

      currentIdx = tEnd;
    }

    if (currentIdx < text.length) {
      builder.addText(text.substring(currentIdx));
    }
  }

  const para = builder.build();
  para.layout(1e6);

  lruSet(resources.lineParagraphCache, cacheKey, para);
  return para;
}

function getCachedLineNumberParagraph(
  resources: SkiaRendererResources,
  lineNum: number,
  isActive: boolean,
  gutterWidth: number,
): SkParagraph {
  const cacheKey = `${lineNum}:${isActive ? 1 : 0}:${gutterWidth}`;
  const existing = lruGet(resources.lineNumberCache, cacheKey);
  if (existing) return existing;

  const para = Skia.ParagraphBuilder.Make(
    {
      textAlign: TextAlign.Right,
      textStyle: {
        fontSize: EDITOR_THEME.fontSize,
        fontFamilies: FONT_FAMILIES,
        color: isActive ? LINE_NUMBER_ACTIVE_COLOR : LINE_NUMBER_INACTIVE_COLOR,
      },
    },
    resources.fontProvider,
  )
    .addText(String(lineNum))
    .build();
  para.layout(Math.max(20, gutterWidth - EDITOR_THEME.gutterPaddingRight));

  lruSet(resources.lineNumberCache, cacheKey, para);
  return para;
}

// ── Windowed Line Fetcher (Zero Multi-MB JSI Copies) ────────────────────────

export interface FetchedLine {
  isLong: boolean;
  lineLen: number;
  rawText: string;   // Full raw line for normal lines, or horizontal slice for long lines
  sliceStart: number; // UTF-16 start offset of rawText inside the line
}

function fetchWindowedLines(
  state: EditorStateManager,
  firstLine: number,
  lastLine: number,
  windowStartCol: number,
  windowColCount: number,
): FetchedLine[] {
  const count = Math.max(0, lastLine - firstLine + 1);
  if (count === 0) return [];
  const result: FetchedLine[] = new Array(count);

  // 1. Single batched O(log P + count) length probe across JSI
  const lengths = state.engine.getLineLengths(firstLine, lastLine);

  // 2. Batch-fetch contiguous runs of normal-length lines; slice long lines in C++
  let i = 0;
  while (i < count) {
    const lineLen = lengths[i] ?? 0;
    if (lineLen > LONG_LINE_THRESHOLD) {
      const lineNum = firstLine + i;
      const rawStart = Math.min(windowStartCol, lineLen);
      const sCol = rawStart > 0
        ? state.engine.getPositionAt(state.engine.getOffsetAt(lineNum, rawStart)).column
        : 0;
      const eCol = Math.min(lineLen, sCol + windowColCount);
      const slice =
        eCol > sCol
          ? state.engine.getTextInRange({
              startLine: lineNum,
              startColumn: sCol,
              endLine: lineNum,
              endColumn: eCol,
            })
          : "";
      result[i] = { isLong: true, lineLen, rawText: slice, sliceStart: sCol };
      i++;
    } else {
      const runStart = i;
      while (i < count && (lengths[i] ?? 0) <= LONG_LINE_THRESHOLD) {
        i++;
      }
      const batch = state.engine.getLines(firstLine + runStart, firstLine + i - 1);
      for (let k = 0; k < i - runStart; k++) {
        const text = batch[k] ?? "";
        result[runStart + k] = {
          isLong: false,
          lineLen: lengths[runStart + k] ?? text.length,
          rawText: text,
          sliceStart: 0,
        };
      }
    }
  }

  return result;
}

// ── Main Draw Functions (Window-Local X & Y Coordinates) ────────────────────

function getFetchedLine(
  fetchedLines: FetchedLine[],
  firstLine: number,
  lineNum: number,
): FetchedLine | null {
  const idx = lineNum - firstLine;
  return idx >= 0 && idx < fetchedLines.length ? fetchedLines[idx] : null;
}

function colToCellsForEntry(
  state: EditorStateManager,
  entry: FetchedLine | null,
  lineNum: number,
  col: number,
): number {
  if (!entry) return state.getVisualColumn(lineNum, col);
  if (entry.isLong) return Math.min(col, entry.lineLen);
  return columnToCells(entry.rawText, col, TAB_SIZE);
}

function getTokensByRow(
  resources: SkiaRendererResources,
  state: EditorStateManager,
  firstLine: number,
  lastLine: number,
): (SyntaxToken[] | undefined)[] {
  const lineCountInWin = Math.max(0, lastLine - firstLine + 1);
  const renderRevision = state.renderRevision;
  const syntaxTokens = state.getSyntaxTokens(firstLine, lastLine);
  let tokensByRow = resources.cachedTokensByRow;
  if (
    resources.cachedTokensSource !== syntaxTokens ||
    resources.cachedTokensRevision !== renderRevision ||
    resources.cachedTokensFirstLine !== firstLine ||
    resources.cachedTokensLastLine !== lastLine ||
    tokensByRow.length !== lineCountInWin
  ) {
    tokensByRow = new Array(lineCountInWin);
    for (let i = 0; i < syntaxTokens.length; i++) {
      const token = syntaxTokens[i];
      const rowIdx = token.line - firstLine;
      if (rowIdx >= 0 && rowIdx < lineCountInWin) {
        let bucket = tokensByRow[rowIdx];
        if (!bucket) {
          bucket = [];
          tokensByRow[rowIdx] = bucket;
        }
        bucket.push(token);
      }
    }
    resources.cachedTokensSource = syntaxTokens;
    resources.cachedTokensRevision = renderRevision;
    resources.cachedTokensFirstLine = firstLine;
    resources.cachedTokensLastLine = lastLine;
    resources.cachedTokensByRow = tokensByRow;
  }
  return tokensByRow;
}

// Dynamic behind-text layer: window background, current-line highlight and selection.
function drawEditorDecorationsToCanvas(
  canvas: SkCanvas,
  state: EditorStateManager,
  resources: SkiaRendererResources,
  firstLine: number,
  lastLine: number,
  windowLeftX: number,
  windowTopY: number,
  windowWidth: number,
  windowHeight: number,
  gutterWidth: number,
  fetchedLines: FetchedLine[],
) {
  const { charWidth } = resources;
  const { lineHeight, contentPaddingLeft } = EDITOR_THEME;

  // Clear bounded window rect.
  canvas.drawRect(
    Skia.XYWHRect(0, 0, windowWidth, windowHeight),
    PAINTS.background,
  );

  // Current line highlight (window-local X & Y).
  if (state.cursorLine >= firstLine && state.cursorLine <= lastLine) {
    const cursorLineLocalY = state.getLineY(state.cursorLine) - windowTopY;
    canvas.drawRect(
      Skia.XYWHRect(0, cursorLineLocalY, windowWidth, lineHeight),
      PAINTS.currentLineHighlight,
    );
  }

  // Selection background (clamped to horizontal window bounds).
  if (
    state.selection &&
    charWidth > 0 &&
    (state.selection.startLine !== state.selection.endLine ||
      state.selection.startColumn !== state.selection.endColumn)
  ) {
    const { startLine, startColumn, endLine, endColumn } = state.selection;
    let sLine = startLine, sCol = startColumn, eLine = endLine, eCol = endColumn;

    if (sLine > eLine || (sLine === eLine && sCol > eCol)) {
      sLine = endLine;
      sCol = endColumn;
      eLine = startLine;
      eCol = startColumn;
    }

    const selFirstLine = Math.max(firstLine, sLine);
    const selLastLine = Math.min(lastLine, eLine);

    for (let lineNum = selFirstLine; lineNum <= selLastLine; lineNum++) {
      const localY = state.getLineY(lineNum) - windowTopY;
      const isFirst = lineNum === sLine;
      const isLast = lineNum === eLine;
      const entry = getFetchedLine(fetchedLines, firstLine, lineNum);
      const lineLen = entry ? entry.lineLen : state.engine.getLineLength(lineNum);

      const colStart = isFirst ? sCol : 0;
      const colEnd = isLast ? eCol : lineLen + 1;

      if (colEnd > colStart) {
        const visualColStart = colToCellsForEntry(state, entry, lineNum, colStart);
        const visualColEnd = colToCellsForEntry(state, entry, lineNum, colEnd);
        const rawStartX = gutterWidth + contentPaddingLeft + visualColStart * charWidth - windowLeftX;
        const rawEndX = gutterWidth + contentPaddingLeft + visualColEnd * charWidth - windowLeftX;
        const clampedStartX = Math.max(0, rawStartX);
        const clampedEndX = Math.min(windowWidth, rawEndX);

        if (clampedEndX > clampedStartX) {
          canvas.drawRect(
            Skia.XYWHRect(clampedStartX, localY, clampedEndX - clampedStartX, lineHeight),
            PAINTS.selectionBg,
          );
        }
      }
    }
  }
}

// Static text layer: only re-recorded when window/content/syntax changes.
function drawEditorTextToCanvas(
  canvas: SkCanvas,
  state: EditorStateManager,
  resources: SkiaRendererResources,
  firstLine: number,
  lastLine: number,
  windowLeftX: number,
  windowTopY: number,
  windowStartCol: number,
  windowColCount: number,
  gutterWidth: number,
  fetchedLines: FetchedLine[],
  tokensByRow: (SyntaxToken[] | undefined)[],
) {
  const { charWidth } = resources;
  const { lineHeight, contentPaddingLeft } = EDITOR_THEME;
  let maxLenGrew = false;

  for (let i = 0; i < fetchedLines.length; i++) {
    const lineNum = firstLine + i;
    const entry = fetchedLines[i];
    const localY = state.getLineY(lineNum) - windowTopY;
    const textY = localY + (lineHeight - EDITOR_THEME.fontSize) / 2;

    if (entry.isLong) {
      if (entry.lineLen > state.maxRenderedLineLength) {
        state.maxRenderedLineLength = entry.lineLen;
        state.maxRenderedLineNum = lineNum;
        maxLenGrew = true;
      }
      if (entry.rawText.length === 0) continue;

      let safeInnerStart = snapToGraphemeBoundary(entry.rawText, 0);
      if (safeInnerStart < entry.rawText.length) {
        const firstCode = entry.rawText.charCodeAt(safeInnerStart);
        if (firstCode >= 0xdc00 && firstCode <= 0xdfff) safeInnerStart++;
      }
      let safeInnerEnd = entry.rawText.length;
      if (safeInnerEnd > safeInnerStart) {
        const lastCode = entry.rawText.charCodeAt(safeInnerEnd - 1);
        if (lastCode >= 0xd800 && lastCode <= 0xdbff) safeInnerEnd--;
      }
      if (safeInnerEnd <= safeInnerStart) continue;
      // Keep 1 cell per '\t' on >4096-char fallback lines to match EditorStateManager column math
      const renderText = entry.rawText.substring(safeInnerStart, safeInnerEnd).replace(/\t/g, " ");
      const docX = gutterWidth + contentPaddingLeft + (entry.sliceStart + safeInnerStart) * charWidth;
      const localX = docX - windowLeftX;
      const para = getCachedLineParagraph(resources, renderText);
      para.paint(canvas, localX, textY);
      continue;
    }

    const rawLine = entry.rawText;
    const lineText = expandTabs(rawLine, TAB_SIZE);

    if (lineText.length * EMOJI_CELLS_MAX > state.maxRenderedLineLength) {
      const lineCells = lineWidthCells(lineText);
      if (lineCells > state.maxRenderedLineLength) {
        state.maxRenderedLineLength = lineCells;
        state.maxRenderedLineNum = lineNum;
        maxLenGrew = true;
      }
    }

    let lineTokens = tokensByRow[i];
    if (lineTokens && lineTokens.length > 0) {
      lineTokens = adjustTokensForTabs(rawLine, lineTokens);
    }

    let renderText = lineText;
    let safeStart = 0;
    let docX = gutterWidth + contentPaddingLeft;

    if (lineText.length > windowColCount && charWidth > 0) {
      const targetStart = windowStartCol > 0 ? cellsToColumn(lineText, windowStartCol, TAB_SIZE) : 0;
      safeStart = snapToGraphemeBoundary(lineText, Math.min(targetStart, lineText.length));
      const targetEnd = cellsToColumn(lineText, windowStartCol + windowColCount, TAB_SIZE);
      let safeEnd = snapToGraphemeBoundary(lineText, Math.min(lineText.length, targetEnd));
      if (safeEnd < lineText.length) {
        safeEnd = nextGraphemeColumn(lineText, safeEnd);
      }
      renderText = lineText.substring(safeStart, safeEnd);
      const startCells = columnToCells(lineText, safeStart, TAB_SIZE);
      docX += startCells * charWidth;
      lineTokens = sliceTokensForRange(lineTokens, safeStart, safeEnd);
    }

    const localX = docX - windowLeftX;
    const para = getCachedLineParagraph(resources, renderText, lineTokens, safeStart);
    para.paint(canvas, localX, textY);
  }

  if (maxLenGrew) state.updateMaxScrollShared();
}

// Dynamic front layer: cursor teardrop and selection handles above text.
function drawEditorHandlesToCanvas(
  canvas: SkCanvas,
  state: EditorStateManager,
  resources: SkiaRendererResources,
  firstLine: number,
  lastLine: number,
  windowLeftX: number,
  windowTopY: number,
  windowWidth: number,
  gutterWidth: number,
  fetchedLines: FetchedLine[],
) {
  const { charWidth } = resources;
  const { lineHeight, contentPaddingLeft, cursorWidth } = EDITOR_THEME;
  const hasRangeSelection =
    state.selection &&
    (state.selection.startLine !== state.selection.endLine ||
      state.selection.startColumn !== state.selection.endColumn);
  const isZeroWidthSelection = state.selection && !hasRangeSelection;

  if (isZeroWidthSelection && charWidth > 0 && state.cursorLine >= firstLine && state.cursorLine <= lastLine) {
    const entry = getFetchedLine(fetchedLines, firstLine, state.cursorLine);
    const cx =
      gutterWidth +
      contentPaddingLeft +
      colToCellsForEntry(state, entry, state.cursorLine, state.cursorColumn) * charWidth -
      windowLeftX;
    const cy = state.getLineY(state.cursorLine) - windowTopY;

    if (cx >= -20 && cx <= windowWidth + 20) {
      canvas.drawRect(Skia.XYWHRect(cx, cy, cursorWidth, lineHeight), PAINTS.cursor);
      canvas.save();
      canvas.translate(cx + cursorWidth / 2, cy + lineHeight + 15);
      canvas.drawPath(WATER_DROP_PATH, PAINTS.handle);
      canvas.restore();
    }
  }

  if (hasRangeSelection && charWidth > 0) {
    const { startLine, startColumn, endLine, endColumn } = state.selection!;
    const drawHandle = (line: number, col: number) => {
      if (line >= firstLine && line <= lastLine) {
        const entry = getFetchedLine(fetchedLines, firstLine, line);
        const visualCol = colToCellsForEntry(state, entry, line, col);
        const x = gutterWidth + contentPaddingLeft + visualCol * charWidth - windowLeftX;
        const y = state.getLineY(line) - windowTopY;

        if (x >= -20 && x <= windowWidth + 20) {
          canvas.drawRect(Skia.XYWHRect(x, y, cursorWidth, lineHeight), PAINTS.handle);
          canvas.save();
          canvas.translate(x + cursorWidth / 2, y + lineHeight + 15);
          canvas.drawPath(WATER_DROP_PATH, PAINTS.handle);
          canvas.restore();
        }
      }
    };

    drawHandle(startLine, startColumn);
    drawHandle(endLine, endColumn);
  }
}

function drawEditorGutterToCanvas(
  canvas: SkCanvas,
  state: EditorStateManager,
  resources: SkiaRendererResources,
  firstLine: number,
  lastLine: number,
  windowTopY: number,
  gutterWidth: number,
) {
  const { baselineOffset, charWidth } = resources;
  const gutterFont = ensureGutterFont(resources);
  const { lineHeight, gutterPaddingRight, fontSize } = EDITOR_THEME;

  if (gutterFont && charWidth > 0) {
    const rightX = gutterWidth - gutterPaddingRight;
    const topOffset = (lineHeight - fontSize) / 2 + baselineOffset;
    for (let lineNum = firstLine; lineNum <= lastLine; lineNum++) {
      const localY = state.getLineY(lineNum) - windowTopY;
      const str = String(lineNum);
      const x = rightX - str.length * charWidth;
      const paint = lineNum === state.cursorLine ? PAINTS.gutterTextActive : PAINTS.gutterTextInactive;
      canvas.drawText(str, x, localY + topOffset, paint, gutterFont);
    }
    return;
  }

  for (let lineNum = firstLine; lineNum <= lastLine; lineNum++) {
    const localY = state.getLineY(lineNum) - windowTopY;
    const textY = localY + (lineHeight - fontSize) / 2;
    const lineNumPara = getCachedLineNumberParagraph(
      resources,
      lineNum,
      lineNum === state.cursorLine,
      gutterWidth,
    );
    lineNumPara.paint(canvas, 0, textY);
  }
}

// ── Public API ──────────────────────────────────────────────────────────────

export interface EditorPictures {
  contentPicture: SkPicture;
  selectionPicture: SkPicture;
  overlayPicture: SkPicture;
  gutterPicture: SkPicture;
  windowTopY: number;
  windowLeftX: number;
  gutterWidth: number;
  contentChanged: boolean;
  selectionChanged: boolean;
  overlayChanged: boolean;
  gutterChanged: boolean;
}

export function createEditorPictures(
  state: EditorStateManager,
  resources: SkiaRendererResources,
  canvasWidth: number,
  canvasHeight: number,
  firstLine: number,
  lastLine: number,
  overrideScrollX?: number,
): EditorPictures {
  const gutterWidth = state.gutterWidth;
  const charWidth = resources.charWidth;
  const scrollX = overrideScrollX ?? state.scrollOffset.x;

  const visibleCols = charWidth > 0 ? Math.ceil(canvasWidth / charWidth) : 80;
  const windowColCount = Math.max(HORIZONTAL_MIN_WINDOW_COLS, visibleCols + HORIZONTAL_OVERSCAN_COLS * 2);
  const firstVisCol = charWidth > 0 ? Math.max(0, Math.floor(scrollX / charWidth)) : 0;
  const windowStartCol = Math.max(0, firstVisCol - HORIZONTAL_OVERSCAN_COLS);

  const windowLeftX = windowStartCol * charWidth;
  const windowTopY = firstLine <= 1 ? 0 : state.getLineY(firstLine);
  const windowBottomY = state.getLineY(lastLine + 2) + 32;
  const windowHeight = Math.max(canvasHeight, windowBottomY - windowTopY);
  const windowWidth = Math.max(
    canvasWidth + 200,
    gutterWidth + EDITOR_THEME.contentPaddingLeft + (windowColCount + 40) * Math.max(charWidth, 8),
  );

  if (resources.cachedState !== state) {
    resources.cachedState = state;
    resources.cachedContentPicture = null;
    resources.cachedContentKey = "";
    resources.cachedSelectionPicture = null;
    resources.cachedSelectionKey = "";
    resources.cachedOverlayPicture = null;
    resources.cachedOverlayKey = "";
    resources.cachedGutterPicture = null;
    resources.cachedGutterKey = "";
    resources.cachedWindowLines = [];
    resources.cachedWindowLinesKey = "";
    resources.cachedTokensSource = null;
    resources.cachedTokensRevision = -1;
    resources.cachedTokensByRow = [];
  }

  const lineCountInWin = Math.max(0, lastLine - firstLine + 1);
  const windowLinesKey = `${state.contentRevision}:${firstLine}:${lastLine}:${windowStartCol}:${windowColCount}`;
  const layoutKey = [
    state.contentRevision,
    state.lineCount,
    charWidth,
    canvasWidth,
    canvasHeight,
    firstLine,
    lastLine,
    windowStartCol,
    windowColCount,
    windowLeftX,
    windowTopY,
    windowWidth,
    windowHeight,
    gutterWidth,
  ].join(":");
  const contentKey = `${state.renderRevision}:${layoutKey}`;

  let fetchedLines = resources.cachedWindowLines;
  const linesCacheMatches =
    resources.cachedWindowLinesKey === windowLinesKey && fetchedLines.length === lineCountInWin;
  const contentCacheMatches =
    resources.cachedContentPicture !== null &&
    resources.cachedContentKey === contentKey &&
    linesCacheMatches;

  let contentChanged = false;
  if (!contentCacheMatches) {
    if (!linesCacheMatches) {
      fetchedLines = fetchWindowedLines(
        state,
        firstLine,
        lastLine,
        windowStartCol,
        windowColCount,
      );
      resources.cachedWindowLines = fetchedLines;
      resources.cachedWindowLinesKey = windowLinesKey;
    }
    const tokensByRow = getTokensByRow(resources, state, firstLine, lastLine);
    resources.cachedContentPicture = createPicture(
      (canvas) => {
        drawEditorTextToCanvas(
          canvas,
          state,
          resources,
          firstLine,
          lastLine,
          windowLeftX,
          windowTopY,
          windowStartCol,
          windowColCount,
          gutterWidth,
          fetchedLines,
          tokensByRow,
        );
      },
      { width: windowWidth, height: windowHeight },
    );
    resources.cachedContentKey = contentKey;
    contentChanged = true;
  }
  const contentPicture = resources.cachedContentPicture!;

  if (state.cursorLine >= firstLine && state.cursorLine <= lastLine) {
    const cursorEntry = getFetchedLine(fetchedLines, firstLine, state.cursorLine);
    if (cursorEntry && !cursorEntry.isLong) {
      state.primeCursorLineCache(state.cursorLine, cursorEntry.rawText);
    }
  }

  const selection = state.selection;
  const selectionPart = selection
    ? `${selection.startLine}:${selection.startColumn}:${selection.endLine}:${selection.endColumn}`
    : "none";
  const selectionKey = `${layoutKey}|line:${state.cursorLine}|sel:${selectionPart}`;
  let selectionChanged = false;
  if (!resources.cachedSelectionPicture || resources.cachedSelectionKey !== selectionKey) {
    resources.cachedSelectionPicture = createPicture(
      (canvas) => {
        drawEditorDecorationsToCanvas(
          canvas,
          state,
          resources,
          firstLine,
          lastLine,
          windowLeftX,
          windowTopY,
          windowWidth,
          windowHeight,
          gutterWidth,
          fetchedLines,
        );
      },
      { width: windowWidth, height: windowHeight },
    );
    resources.cachedSelectionKey = selectionKey;
    selectionChanged = true;
  }
  const selectionPicture = resources.cachedSelectionPicture!;

  const overlayKey = selection
    ? `${layoutKey}|cur:${state.cursorLine}:${state.cursorColumn}|sel:${selectionPart}`
    : `${layoutKey}|none`;
  let overlayChanged = false;
  if (!resources.cachedOverlayPicture || resources.cachedOverlayKey !== overlayKey) {
    resources.cachedOverlayPicture = createPicture(
      (canvas) => {
        drawEditorHandlesToCanvas(
          canvas,
          state,
          resources,
          firstLine,
          lastLine,
          windowLeftX,
          windowTopY,
          windowWidth,
          gutterWidth,
          fetchedLines,
        );
      },
      { width: windowWidth, height: windowHeight },
    );
    resources.cachedOverlayKey = overlayKey;
    overlayChanged = true;
  }
  const overlayPicture = resources.cachedOverlayPicture!;

  const gutterKey = `${firstLine}:${lastLine}:${state.cursorLine}:${windowHeight}:${gutterWidth}`;
  let gutterChanged = false;
  if (!resources.cachedGutterPicture || resources.cachedGutterKey !== gutterKey) {
    // Do not call dispose() on the replaced SkPicture while the UI thread may still read it
    // from gutterPictureSV; let JSI/Hermes GC release it once UI swaps to the new picture.
    resources.cachedGutterKey = gutterKey;
    resources.cachedGutterPicture = createPicture(
      (canvas) => {
        drawEditorGutterToCanvas(
          canvas,
          state,
          resources,
          firstLine,
          lastLine,
          windowTopY,
          gutterWidth,
        );
      },
      { width: gutterWidth, height: windowHeight },
    );
    gutterChanged = true;
  }

  return {
    contentPicture,
    selectionPicture,
    overlayPicture,
    gutterPicture: resources.cachedGutterPicture!,
    windowTopY,
    windowLeftX,
    gutterWidth,
    contentChanged,
    selectionChanged,
    overlayChanged,
    gutterChanged,
  };
}

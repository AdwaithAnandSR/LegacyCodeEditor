import {
  createEditorEngine,
  type EditorEngine,
  type SyntaxLanguage,
  type SyntaxToken,
  type TextRange,
} from "editor-engine";

import {
  cellsToColumn,
  columnToCells,
  columnToVisual,
  EditorStateManager,
  expandTabs,
  lineWidthCells,
  nextColumnInText,
  nextGraphemeColumn,
  prevColumnInText,
  prevGraphemeColumn,
  setEmojiCells,
  snapColumnInText,
  snapToGraphemeBoundary,
  SYNTAX_DELETION_BURST_IDLE_MS,
  visualToColumn,
} from "../EditorStateManager";

jest.mock("editor-engine", () => ({
  createEditorEngine: jest.fn(),
}));

jest.mock("react-native-reanimated", () => ({
  withTiming: jest.fn((value: number) => value),
  cancelAnimation: jest.fn(),
  runOnJS: jest.fn((fn: () => void) => fn),
}));

class FakeEditorEngine {
  private lines = [""];

  tabSize = 4;
  insertSpaces = true;
  lineEnding: "lf" | "crlf" = "lf";
  language: SyntaxLanguage = "javascript";
  modified = false;
  syntaxStatus = 0;
  syntaxStatusRequests = 0;
  syntaxRequests: [number, number][] = [];
  syntaxTokens: SyntaxToken[] = [
    { line: 1, startColumn: 0, endColumn: 2, tokenType: "keyword" },
  ];
  disposed = false;

  get lineCount(): number {
    return this.lines.length;
  }

  get characterCount(): number {
    return (
      this.lines.reduce((total, line) => total + line.length, 0) +
      Math.max(0, this.lines.length - 1)
    );
  }

  loadContent(content: string) {
    this.lines = content.split("\n");
    this.modified = false;
  }

  markSaved() {
    this.modified = false;
  }

  getContent(): string {
    return this.lines.join("\n");
  }

  getLine(lineNumber: number): string {
    return this.lines[lineNumber - 1] ?? "";
  }

  getLineLength(lineNumber: number): number {
    return this.getLine(lineNumber).length;
  }

  getLineLengths(startLine: number, endLine: number): number[] {
    const lengths: number[] = [];
    for (let line = startLine; line <= endLine; line++) {
      lengths.push(this.getLineLength(line));
    }
    return lengths;
  }

  getLines(startLine: number, endLine: number): string[] {
    const lines: string[] = [];
    for (let line = startLine; line <= endLine; line++) {
      lines.push(this.getLine(line));
    }
    return lines;
  }

  private offsetAt(line: number, column: number): number {
    const clampedLine = Math.max(1, Math.min(Math.floor(line), this.lines.length));
    let offset = 0;
    for (let i = 0; i < clampedLine - 1; i++) {
      offset += this.lines[i].length + 1;
    }
    const lineLength = (this.lines[clampedLine - 1] ?? "").length;
    return offset + Math.max(0, Math.min(Math.floor(column), lineLength));
  }

  private positionAt(offset: number): { line: number; column: number } {
    let remaining = Math.max(0, Math.floor(offset));
    for (let i = 0; i < this.lines.length; i++) {
      const lineLength = this.lines[i].length;
      if (remaining <= lineLength) {
        return { line: i + 1, column: remaining };
      }
      remaining -= lineLength + 1;
    }
    const lastLine = this.lines.length;
    return { line: lastLine, column: (this.lines[lastLine - 1] ?? "").length };
  }

  getOffsetAt(line: number, column: number): number {
    return this.offsetAt(line, column);
  }

  getPositionAt(offset: number): { line: number; column: number } {
    return this.positionAt(offset);
  }

  getTextInRange(range: TextRange): string {
    const start = this.offsetAt(range.startLine, range.startColumn);
    const end = this.offsetAt(range.endLine, range.endColumn);
    const from = Math.min(start, end);
    const to = Math.max(start, end);
    return this.getContent().slice(from, to);
  }

  insertText(line: number, column: number, text: string) {
    const content = this.getContent();
    const offset = this.offsetAt(line, column);
    this.lines = (content.slice(0, offset) + text + content.slice(offset)).split("\n");
    this.modified = true;
    return this.positionAt(offset + text.length);
  }

  deleteText(range: TextRange) {
    const start = this.offsetAt(range.startLine, range.startColumn);
    const end = this.offsetAt(range.endLine, range.endColumn);
    const from = Math.min(start, end);
    const to = Math.max(start, end);
    const content = this.getContent();
    this.lines = (content.slice(0, from) + content.slice(to)).split("\n");
    this.modified = true;
  }

  replaceText(range: TextRange, newText: string) {
    const start = this.offsetAt(range.startLine, range.startColumn);
    const end = this.offsetAt(range.endLine, range.endColumn);
    const from = Math.min(start, end);
    const to = Math.max(start, end);
    const content = this.getContent();
    this.lines = (content.slice(0, from) + newText + content.slice(to)).split("\n");
    this.modified = true;
    return this.positionAt(from + newText.length);
  }

  clampPosition(line: number, column: number) {
    const clampedLine = Math.max(1, Math.min(Math.floor(line), this.lines.length));
    const clampedColumn = Math.max(
      0,
      Math.min(Math.floor(column), this.getLineLength(clampedLine)),
    );
    return { line: clampedLine, column: clampedColumn };
  }

  getSyntaxTokens(startLine: number, endLine: number): SyntaxToken[] {
    this.syntaxRequests.push([startLine, endLine]);
    return this.syntaxTokens.map((token) => ({ ...token }));
  }

  getSyntaxStatus(): number {
    this.syntaxStatusRequests++;
    return this.syntaxStatus;
  }

  dispose() {
    this.disposed = true;
  }
}

const mockedCreateEditorEngine = createEditorEngine as jest.MockedFunction<
  typeof createEditorEngine
>;
const managers: EditorStateManager[] = [];

function setup(content = ""): { manager: EditorStateManager; engine: FakeEditorEngine } {
  const engine = new FakeEditorEngine();
  mockedCreateEditorEngine.mockReturnValueOnce(engine as unknown as EditorEngine);
  const manager = new EditorStateManager();
  managers.push(manager);
  if (content) manager.loadContent(content);
  return { manager, engine };
}

beforeEach(() => {
  mockedCreateEditorEngine.mockReset();
  managers.length = 0;
});

afterEach(() => {
  for (const manager of managers.splice(0)) manager.dispose();
  jest.useRealTimers();
  setEmojiCells(2);
});

describe("EditorStateManager disposal lifecycle", () => {
  test("keeps the engine alive until the last mounted UI releases its lease", () => {
    const { manager, engine } = setup("content");
    const release = manager.acquireUILifecycle();

    manager.requestDispose();
    expect(engine.disposed).toBe(false);

    release();
    expect(engine.disposed).toBe(true);
    release();
  });

  test("defers unattached disposal past the current task", () => {
    jest.useFakeTimers();
    const { manager, engine } = setup("content");

    manager.requestDispose();
    expect(engine.disposed).toBe(false);

    jest.advanceTimersByTime(0);
    expect(engine.disposed).toBe(true);
  });

  test("cancels a pending timer if UI attaches before deferred disposal", () => {
    jest.useFakeTimers();
    const { manager, engine } = setup("content");

    manager.requestDispose();
    const release = manager.acquireUILifecycle();
    jest.advanceTimersByTime(0);
    expect(engine.disposed).toBe(false);

    release();
    expect(engine.disposed).toBe(true);
  });
});

describe("cursor movement batching", () => {
  test("moves across multiple graphemes without per-grapheme engine reads", () => {
    const { manager, engine } = setup("a👨‍👩‍👧‍👦b\nsecond");
    const getLine = jest.spyOn(engine, "getLine");
    const getLineLength = jest.spyOn(engine, "getLineLength");
    manager.setCursor(1, 0);

    getLine.mockClear();
    getLineLength.mockClear();
    manager.moveCursorHorizontal(2, true);
    expect(manager.cursorLine).toBe(1);
    expect(manager.cursorColumn).toBe(12);
    expect(getLine).not.toHaveBeenCalled();
    expect(getLineLength).not.toHaveBeenCalled();

    getLine.mockClear();
    getLineLength.mockClear();
    manager.moveCursorHorizontal(2, true);
    expect(manager.cursorLine).toBe(2);
    expect(manager.cursorColumn).toBe(0);
    expect(getLine.mock.calls.length).toBeLessThanOrEqual(1);
    expect(getLineLength.mock.calls.length).toBeLessThanOrEqual(1);
  });
});

describe("editor text and grapheme utilities", () => {
  test("maps columns, tab stops, and cells consistently", () => {
    expect(columnToVisual("a\tb", 3, 2)).toBe(3);
    expect(visualToColumn("a\tb", 2, 2)).toBe(2);
    expect(columnToCells("a\tb", 3, 2)).toBe(3);
    expect(cellsToColumn("a\tb", 2, 2)).toBe(2);
    expect(expandTabs("a\tb", 2)).toBe("a b");

    expect(columnToCells("a😀b", 1)).toBe(1);
    expect(columnToCells("a😀b", 3)).toBe(3);
    expect(columnToCells("a😀b", 4)).toBe(4);
    expect(cellsToColumn("a😀b", 4)).toBe(4);
    expect(lineWidthCells("abc")).toBe(3);
    expect(lineWidthCells("a\tb")).toBe(3);
    expect(lineWidthCells("a😀b")).toBe(4);

    setEmojiCells(2.5);
    expect(columnToCells("a😀b", 3)).toBe(3.5);
    expect(cellsToColumn("a😀b", 3.5)).toBe(3);
    setEmojiCells(99);
    expect(columnToCells("a😀b", 3)).toBe(3);
  });

  test("steps over surrogate pairs and emoji grapheme clusters", () => {
    expect(prevColumnInText("a😀b", 3)).toBe(1);
    expect(nextColumnInText("a😀b", 1)).toBe(3);
    expect(snapColumnInText("a😀b", 2)).toBe(1);

    expect(nextGraphemeColumn("a😀b", 1)).toBe(3);
    expect(prevGraphemeColumn("a😀b", 3)).toBe(1);

    const family = "👨‍👩‍👧";
    expect(nextGraphemeColumn(family, 0)).toBe(family.length);
    expect(prevGraphemeColumn(family, family.length)).toBe(0);
    for (let col = 1; col < family.length; col++) {
      expect(snapToGraphemeBoundary(family, col)).toBe(0);
    }

    const flag = "🇺🇸";
    expect(nextGraphemeColumn(flag, 0)).toBe(flag.length);
    expect(prevGraphemeColumn(flag, flag.length)).toBe(0);
    expect(snapToGraphemeBoundary(flag, 2)).toBe(0);
  });
});

describe("EditorStateManager syntax cache and polling", () => {
  test("caches viewport syntax tokens and invalidates on edits", () => {
    const { manager, engine } = setup("const a = 1;");

    const first = manager.getSyntaxTokens(1, 1);
    expect(engine.syntaxRequests).toEqual([[1, 1]]);
    expect(manager.getSyntaxTokens(1, 1)).toBe(first);
    expect(engine.syntaxRequests).toEqual([[1, 1]]);

    const second = manager.getSyntaxTokens(1, 2);
    expect(engine.syntaxRequests).toEqual([
      [1, 1],
      [1, 2],
    ]);
    expect(second).not.toBe(first);

    manager.insertAtCursor("x");
    expect(engine.getContent()).toBe("xconst a = 1;");

    const afterEdit = manager.getSyntaxTokens(1, 1);
    expect(engine.syntaxRequests).toHaveLength(3);
    expect(afterEdit).not.toBe(first);
  });

  test("status 0 clears polling without discarding cached tokens and resets backoff", () => {
    jest.useFakeTimers();
    const { manager, engine } = setup("const a = 1;");
    const first = manager.getSyntaxTokens(1, 1);

    engine.syntaxStatus = 1;
    engine.syntaxStatusRequests = 0;
    manager.syncSyntaxRefreshTimer();
    expect(engine.syntaxStatusRequests).toBe(1);

    engine.syntaxStatus = 0;
    manager.syncSyntaxRefreshTimer();
    expect(engine.syntaxStatusRequests).toBe(2);
    expect(manager.getSyntaxTokens(1, 1)).toBe(first);
    expect(engine.syntaxRequests).toHaveLength(1);

    jest.advanceTimersByTime(2000);
    expect(engine.syntaxStatusRequests).toBe(2);

    engine.syntaxStatus = 1;
    engine.syntaxStatusRequests = 0;
    manager.syncSyntaxRefreshTimer();
    expect(engine.syntaxStatusRequests).toBe(1);
    jest.advanceTimersByTime(149);
    expect(engine.syntaxStatusRequests).toBe(1);
    jest.advanceTimersByTime(1);
    expect(engine.syntaxStatusRequests).toBe(2);
  });

  test("polls with capped exponential backoff and repaints when done", () => {
    jest.useFakeTimers();
    const { manager, engine } = setup("const a = 1;");
    const invalidate = jest.fn();
    manager.setInvalidate(invalidate);

    engine.syntaxStatus = 1;
    engine.syntaxStatusRequests = 0;
    manager.syncSyntaxRefreshTimer();
    expect(engine.syntaxStatusRequests).toBe(1);

    jest.advanceTimersByTime(149);
    expect(engine.syntaxStatusRequests).toBe(1);
    jest.advanceTimersByTime(1);
    expect(engine.syntaxStatusRequests).toBe(2);

    jest.advanceTimersByTime(299);
    expect(engine.syntaxStatusRequests).toBe(2);
    jest.advanceTimersByTime(1);
    expect(engine.syntaxStatusRequests).toBe(3);

    jest.advanceTimersByTime(599);
    expect(engine.syntaxStatusRequests).toBe(3);
    jest.advanceTimersByTime(1);
    expect(engine.syntaxStatusRequests).toBe(4);

    jest.advanceTimersByTime(1199);
    expect(engine.syntaxStatusRequests).toBe(4);
    jest.advanceTimersByTime(1);
    expect(engine.syntaxStatusRequests).toBe(5);

    jest.advanceTimersByTime(1199);
    expect(engine.syntaxStatusRequests).toBe(5);
    jest.advanceTimersByTime(1);
    expect(engine.syntaxStatusRequests).toBe(6);

    engine.syntaxStatus = 2;
    jest.advanceTimersByTime(1199);
    expect(engine.syntaxStatusRequests).toBe(6);
    expect(invalidate).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(engine.syntaxStatusRequests).toBe(7);
    expect(invalidate).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(5000);
    expect(engine.syntaxStatusRequests).toBe(7);
  });

  test("completed background parse invalidates cached tokens and repaints once", () => {
    const { manager, engine } = setup("const a = 1;");
    const first = manager.getSyntaxTokens(1, 1);
    const invalidate = jest.fn();
    manager.setInvalidate(invalidate);

    engine.syntaxStatus = 2;
    manager.syncSyntaxRefreshTimer();

    expect(invalidate).toHaveBeenCalledTimes(1);
    const refreshed = manager.getSyntaxTokens(1, 1);
    expect(refreshed).not.toBe(first);
    expect(engine.syntaxRequests).toEqual([
      [1, 1],
      [1, 1],
    ]);
  });

  test("freezes syntax tokens during rapid backspace bursts and refreshes after idle", () => {
    jest.useFakeTimers();
    const { manager, engine } = setup("const a = 1;");
    manager.setCursor(1, manager.getContent().length);
    const first = manager.getSyntaxTokens(1, 1);
    expect(engine.syntaxRequests).toHaveLength(1);

    const invalidate = jest.fn();
    manager.setInvalidate(invalidate);
    const renderRevision = manager.renderRevision;

    manager.backspace();
    manager.backspace();
    manager.backspace();
    expect(engine.getContent()).toBe("const a =");
    expect(manager.getSyntaxTokens(1, 1)).toBe(first);
    expect(manager.renderRevision).toBe(renderRevision);
    expect(engine.syntaxRequests).toHaveLength(1);

    // Each further Backspace extends the idle window without refetching syntax tokens.
    jest.advanceTimersByTime(SYNTAX_DELETION_BURST_IDLE_MS - 1);
    manager.backspace();
    jest.advanceTimersByTime(SYNTAX_DELETION_BURST_IDLE_MS - 1);
    expect(manager.getSyntaxTokens(1, 1)).toBe(first);
    expect(engine.syntaxRequests).toHaveLength(1);

    invalidate.mockClear();
    jest.advanceTimersByTime(1);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(engine.syntaxRequests).toHaveLength(1);

    const refreshed = manager.getSyntaxTokens(1, 1);
    expect(refreshed).not.toBe(first);
    expect(engine.syntaxRequests).toEqual([
      [1, 1],
      [1, 1],
    ]);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("defers background syntax completion until a deletion burst ends", () => {
    jest.useFakeTimers();
    const { manager, engine } = setup("const a = 1;");
    const first = manager.getSyntaxTokens(1, 1);
    const invalidate = jest.fn();
    manager.setInvalidate(invalidate);

    engine.syntaxStatus = 1;
    engine.syntaxStatusRequests = 0;
    manager.syncSyntaxRefreshTimer();
    expect(engine.syntaxStatusRequests).toBe(1);

    manager.setCursor(1, manager.getContent().length);
    manager.backspace();
    invalidate.mockClear();
    engine.syntaxStatus = 2;
    engine.syntaxStatusRequests = 0;

    jest.advanceTimersByTime(SYNTAX_DELETION_BURST_IDLE_MS - 1);
    expect(engine.syntaxStatusRequests).toBe(0);
    expect(manager.getSyntaxTokens(1, 1)).toBe(first);

    jest.advanceTimersByTime(1);
    expect(engine.syntaxStatusRequests).toBeGreaterThanOrEqual(1);
    expect(invalidate).toHaveBeenCalled();
    expect(manager.getSyntaxTokens(1, 1)).not.toBe(first);
    expect(engine.syntaxRequests).toHaveLength(2);
  });

  test("typing during a deletion burst refreshes syntax immediately and cancels the timer", () => {
    jest.useFakeTimers();
    const { manager, engine } = setup("const a = 1;");
    manager.setCursor(1, manager.getContent().length);
    const first = manager.getSyntaxTokens(1, 1);

    manager.backspace();
    expect(jest.getTimerCount()).toBe(1);

    manager.insertAtCursor("x");
    expect(jest.getTimerCount()).toBe(0);
    expect(manager.getSyntaxTokens(1, 1)).not.toBe(first);
    expect(engine.syntaxRequests).toHaveLength(2);

    jest.advanceTimersByTime(1000);
    expect(engine.syntaxRequests).toHaveLength(2);
  });

  test("indent clears pending polling, token cache, and max line width", () => {
    jest.useFakeTimers();
    const { manager, engine } = setup("abc");
    const cached = manager.getSyntaxTokens(1, 1);

    engine.syntaxStatus = 1;
    manager.syncSyntaxRefreshTimer();
    expect(jest.getTimerCount()).toBe(1);

    manager.maxRenderedLineLength = 10;
    manager.maxRenderedLineNum = 1;
    manager.cursorLine = 1;
    manager.cursorColumn = 0;
    manager.indent();

    expect(engine.getLine(1)).toBe("  abc");
    expect(manager.maxRenderedLineLength).toBe(0);
    expect(manager.maxRenderedLineNum).toBe(0);
    expect(manager.cursorColumn).toBe(2);
    expect(jest.getTimerCount()).toBe(0);

    const afterIndent = manager.getSyntaxTokens(1, 1);
    expect(afterIndent).not.toBe(cached);
    expect(engine.syntaxRequests).toHaveLength(2);

    engine.syntaxStatusRequests = 0;
    manager.syncSyntaxRefreshTimer();
    expect(engine.syntaxStatusRequests).toBe(1);
    jest.advanceTimersByTime(149);
    expect(engine.syntaxStatusRequests).toBe(1);
    jest.advanceTimersByTime(1);
    expect(engine.syntaxStatusRequests).toBe(2);
  });

  test("insertPair resets max line width and syntax cache", () => {
    const { manager, engine } = setup("const a = 1;");
    const cached = manager.getSyntaxTokens(1, 1);
    manager.maxRenderedLineLength = 20;
    manager.maxRenderedLineNum = 2;
    manager.cursorLine = 1;
    manager.cursorColumn = 0;

    manager.insertPair("(", ")");

    expect(engine.getLine(1)).toBe("()const a = 1;");
    expect(manager.maxRenderedLineLength).toBe(0);
    expect(manager.maxRenderedLineNum).toBe(0);
    expect(manager.cursorColumn).toBe(1);
    expect(manager.getSyntaxTokens(1, 1)).not.toBe(cached);
    expect(engine.syntaxRequests).toHaveLength(2);
  });

  test("setLanguage updates the engine and invalidates cached syntax tokens", () => {
    const { manager, engine } = setup("{ \"a\": 1 }");
    const cached = manager.getSyntaxTokens(1, 1);

    manager.setLanguage("json");

    expect(engine.language).toBe("json");
    expect(manager.getSyntaxTokens(1, 1)).not.toBe(cached);
    expect(engine.syntaxRequests).toHaveLength(2);

    const requests = engine.syntaxRequests.length;
    manager.setLanguage("json");
    expect(engine.syntaxRequests).toHaveLength(requests);
  });

  test("notifies document-change listeners when dirty state toggles", () => {
    const { manager } = setup("abc");
    const listener = jest.fn();
    manager.setOnDocumentChange(listener);

    expect(manager.isModified()).toBe(false);
    expect(manager.getContent()).toBe("abc");
    manager.insertAtCursor("x");
    expect(manager.isModified()).toBe(true);
    expect(manager.getContent()).toBe("xabc");
    expect(listener).toHaveBeenCalledTimes(1);

    manager.cursorColumn = 0;
    manager.setCursor(1, 0);
    expect(listener).toHaveBeenCalledTimes(1);

    manager.markSaved();
    expect(manager.isModified()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  test("notifies content-change listeners on edits but not cursor moves or saves", () => {
    const { manager } = setup("abc");
    const listener = jest.fn();
    manager.setOnContentChange(listener);

    manager.setCursor(1, 1);
    manager.setLanguage("json");
    manager.markSaved();
    expect(listener).not.toHaveBeenCalled();

    manager.insertAtCursor("x");
    expect(manager.getContent()).toBe("axbc");
    expect(listener).toHaveBeenCalledTimes(1);

    manager.backspace();
    expect(manager.getContent()).toBe("abc");
    expect(listener).toHaveBeenCalledTimes(2);

    manager.setCursor(1, 0);
    expect(listener).toHaveBeenCalledTimes(2);

    manager.dispose();
    manager.insertAtCursor("ignored");
    expect(listener).toHaveBeenCalledTimes(2);
  });

  test("applyPreferences updates indentation and line endings without editing content", () => {
    const { manager, engine } = setup("const a = 1;");
    const listener = jest.fn();
    manager.setOnDocumentChange(listener);

    manager.applyPreferences({ insertSpaces: false, lineEnding: "crlf" });

    expect(engine.insertSpaces).toBe(false);
    expect(engine.lineEnding).toBe("crlf");
    expect(manager.isModified()).toBe(false);
    expect(engine.getContent()).toBe("const a = 1;");
    expect(listener).not.toHaveBeenCalled();

    manager.applyPreferences({ insertSpaces: true });
    expect(engine.insertSpaces).toBe(true);
    expect(engine.lineEnding).toBe("crlf");
  });

  test("detaches live scroll shared values while preserving the last position", () => {
    const { manager } = setup("abc");
    const scrollX = { value: 4 };
    const scrollY = { value: 12 };
    const maxScrollX = { value: 0 };
    const maxScrollY = { value: 0 };

    manager.setScrollSharedValues(
      scrollX as never,
      scrollY as never,
      maxScrollX as never,
      maxScrollY as never,
    );
    expect(manager.scrollOffset).toEqual({ x: 4, y: 12 });
    expect(manager.scrollOffset).toBe(manager.scrollOffset);

    scrollX.value = 30;
    scrollY.value = 70;
    expect(manager.scrollOffset).toEqual({ x: 30, y: 70 });
    expect(manager.scrollOffset).toBe(manager.scrollOffset);
    manager.detachScrollSharedValues();
    expect(manager.scrollOffset).toEqual({ x: 30, y: 70 });

    // A new document now owns those shared values; this manager keeps its saved offset.
    scrollX.value = 999;
    scrollY.value = 999;
    expect(manager.scrollOffset).toEqual({ x: 30, y: 70 });
  });

  test("notifies view state changes for cursor moves and JS scrolls", () => {
    const { manager } = setup("abc\ndef");
    manager.setViewport(400, 300);
    manager.setCharWidth(8);
    const listener = jest.fn();
    manager.setOnViewStateChange(listener);

    manager.setCursor(2, 1);
    expect(listener).toHaveBeenCalled();

    listener.mockClear();
    manager.scrollTo(10);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("EditorStateManager engine visibility", () => {
  test("keeps the native engine out of enumerable prop traversal", () => {
    const { manager, engine } = setup("abc");

    expect(manager.engine).toBe(engine);
    expect(Object.prototype.propertyIsEnumerable.call(manager, "engine")).toBe(false);
    expect(Object.keys(manager)).not.toContain("engine");
  });
});

describe("EditorStateManager scrollToCursor", () => {
  function setupScroll(content: string) {
    const { manager } = setup(content);
    manager.setViewport(400, 400);
    manager.setCharWidth(8);
    return manager;
  }

  test("does not scroll vertically while the cursor is inside the top 75%", () => {
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n");
    const manager = setupScroll(lines);
    manager.scrollOffset = { x: 0, y: 100 };
    const animate = jest.spyOn(manager, "animateScrollTo");

    // Line 19 starts at 368px (doc) -> 268px visible; bottom at 288px, inside 0..300px.
    const lastY = () => animate.mock.calls.at(-1)?.[1];

    manager.setCursor(19, 0);
    manager.scrollToCursor();
    expect(lastY()).toBe(100);

    // Typing/typewriter does not scroll either while inside the safe area.
    manager.setKeyboardMetrics(true, 0);
    manager.insertAtCursor("x");
    expect(lastY()).toBe(100);
  });

  test("scrolls when the cursor leaves the safe area below or above", () => {
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n");
    const manager = setupScroll(lines);
    manager.scrollOffset = { x: 0, y: 100 };
    const animate = jest.spyOn(manager, "animateScrollTo");

    const lastY = () => animate.mock.calls.at(-1)?.[1];

    // Line 20 bottom is 408px -> 308px visible, past the 300px safe bottom.
    manager.setCursor(20, 0);
    manager.scrollToCursor();
    expect(lastY()).toBe(108);

    // Cursor above the viewport top scrolls back to its line.
    manager.scrollOffset = { x: 0, y: 300 };
    manager.setCursor(10, 0);
    manager.scrollToCursor();
    expect(lastY()).toBe(188);
  });

  test("centers via typewriter/forceCenter only when outside the safe area", () => {
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n");
    const manager = setupScroll(lines);
    manager.scrollOffset = { x: 0, y: 100 };
    const animate = jest.spyOn(manager, "animateScrollTo");

    const lastY = () => animate.mock.calls.at(-1)?.[1];

    manager.setCursor(19, 0);
    manager.scrollToCursor(true);
    expect(lastY()).toBe(100);

    manager.setCursor(30, 0);
    // cursorY=588, lineHeight=20, visibleHeight=400, center target = 588 - 200 + 10 = 398
    manager.scrollToCursor(true);
    expect(lastY()).toBe(398);
  });
});

describe("EditorStateManager floating menu", () => {
  function setupMenu(): { manager: EditorStateManager; engine: FakeEditorEngine } {
    const { manager, engine } = setup("0123456789\nsecond\nthird\nfourth\nfifth");
    manager.setViewport(400, 300);
    manager.setCharWidth(8);
    manager.setFloatingMenuSize(120, 40);
    return { manager, engine };
  }

  test("centers over a single-line selection and flips below near the top", () => {
    const { manager } = setupMenu();
    manager.selection = { startLine: 1, startColumn: 2, endLine: 1, endColumn: 6 };

    expect(manager.getFloatingMenuBounds()).toEqual({
      x: 38,
      y: 73,
      width: 120,
      height: 40,
    });
  });

  test("clamps to the right, left, and uses selection start for multi-line ranges", () => {
    const { manager } = setupMenu();
    manager.selection = { startLine: 1, startColumn: 9, endLine: 1, endColumn: 10 };
    manager.setViewport(150, 300);
    expect(manager.getFloatingMenuBounds()?.x).toBe(22);

    manager.setViewport(400, 300);
    manager.setFloatingMenuSize(200, 40);
    manager.selection = { startLine: 1, startColumn: 0, endLine: 1, endColumn: 1 };
    expect(manager.getFloatingMenuBounds()?.x).toBe(8);

    manager.setFloatingMenuSize(120, 40);
    manager.selection = { startLine: 1, startColumn: 2, endLine: 2, endColumn: 4 };
    expect(manager.getFloatingMenuBounds()).toMatchObject({ x: 22, y: 93 });

    manager.selection = { startLine: 2, startColumn: 4, endLine: 1, endColumn: 2 };
    expect(manager.getFloatingMenuBounds()).toMatchObject({ x: 22, y: 93 });
  });

  test("hides while dragging, scrolling, or manually dismissed", () => {
    const { manager } = setupMenu();
    manager.selection = { startLine: 1, startColumn: 2, endLine: 1, endColumn: 6 };

    expect(manager.getFloatingMenuBounds()).not.toBeNull();
    manager.isDraggingSelection = true;
    expect(manager.getFloatingMenuBounds()).toBeNull();
    manager.isDraggingSelection = false;

    manager.floatingMenuVisible = false;
    expect(manager.getFloatingMenuBounds()).toBeNull();
    manager.floatingMenuVisible = true;

    manager.isFingerScrolling = true;
    expect(manager.getFloatingMenuBounds()).toBeNull();
    manager.isFingerScrolling = false;
    expect(manager.getFloatingMenuBounds()).not.toBeNull();
  });

  test("snapshot includes viewport width so UI subscribers refresh bounds", () => {
    const { manager } = setupMenu();
    const listener = jest.fn();
    const unsubscribe = manager.subscribeUI(listener);
    manager.selection = { startLine: 1, startColumn: 2, endLine: 1, endColumn: 6 };

    manager.notifyUI();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(manager.cachedFloatingMenuSnapshot).toBe("1:2-1:6,0,0,300,400");
    expect(manager.cachedFloatingMenuState?.bounds).toEqual({
      x: 38,
      y: 73,
      width: 120,
      height: 40,
    });

    manager.setViewport(60, 300);
    manager.notifyUI();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(manager.cachedFloatingMenuSnapshot).toBe("1:2-1:6,0,0,300,60");
    expect(manager.cachedFloatingMenuState?.bounds.x).toBe(8);

    unsubscribe();
    manager.setViewport(400, 300);
    manager.notifyUI();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

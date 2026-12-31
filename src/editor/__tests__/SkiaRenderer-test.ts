import {
  createEditorEngine,
  type EditorEngine,
  type SyntaxLanguage,
  type SyntaxToken,
  type TextRange,
} from "editor-engine";
import * as SkiaModule from "@shopify/react-native-skia";

import {
  EditorStateManager,
  setEmojiCells,
  SYNTAX_DELETION_BURST_IDLE_MS,
} from "../EditorStateManager";
import {
  createEditorPictures,
  createRendererResources,
  disposeRendererResources,
  type SkiaRendererResources,
} from "../SkiaRenderer";

jest.mock("editor-engine", () => ({
  createEditorEngine: jest.fn(),
}));

jest.mock("react-native-reanimated", () => ({
  withTiming: jest.fn((value: number) => value),
  cancelAnimation: jest.fn(),
  runOnJS: jest.fn((fn: () => void) => fn),
}));

jest.mock("@shopify/react-native-skia", () => {
  let nextPictureId = 0;

  const makeParagraph = () => ({
    layout: jest.fn(),
    getMinIntrinsicWidth: () => 8,
    getLineMetrics: () => [{ baseline: 12 }],
    paint: jest.fn(),
    dispose: jest.fn(),
  });

  const makeBuilder = () => {
    const builder = {
      addText: jest.fn(),
      pushStyle: jest.fn(),
      pop: jest.fn(),
      build: jest.fn(() => makeParagraph()),
    };
    builder.addText.mockReturnValue(builder);
    builder.pushStyle.mockReturnValue(builder);
    builder.pop.mockReturnValue(builder);
    return builder;
  };

  const createPicture = jest.fn((draw: (canvas: unknown) => void) => {
    draw({
      drawRect: jest.fn(),
      drawText: jest.fn(),
      drawPath: jest.fn(),
      save: jest.fn(),
      translate: jest.fn(),
      restore: jest.fn(),
    });
    nextPictureId += 1;
    return { id: nextPictureId, draw };
  });

  return {
    Skia: {
      Paint: jest.fn(() => ({ setColor: jest.fn(), setStyle: jest.fn() })),
      Color: jest.fn((...args: unknown[]) => args),
      Path: { MakeFromSVGString: jest.fn(() => ({ path: true })) },
      XYWHRect: jest.fn((x: number, y: number, width: number, height: number) => ({
        x,
        y,
        width,
        height,
      })),
      ParagraphBuilder: { Make: jest.fn(() => makeBuilder()) },
      Font: jest.fn(() => ({ dispose: jest.fn() })),
    },
    PaintStyle: { Fill: 0, Stroke: 1 },
    FontStyle: { Normal: 0, Italic: 1 },
    TextAlign: { Left: 0, Center: 1, Right: 2 },
    createPicture,
  };
});

const mockedCreateEditorEngine = createEditorEngine as jest.MockedFunction<
  typeof createEditorEngine
>;
const mockedCreatePicture = SkiaModule.createPicture as unknown as jest.Mock;

class FakeEditorEngine {
  private lines = [""];

  tabSize = 2;
  insertSpaces = true;
  lineEnding: "lf" | "crlf" = "lf";
  language: SyntaxLanguage = "javascript";
  modified = false;
  syntaxStatus = 0;
  syntaxTokens: SyntaxToken[] = [
    { line: 1, startColumn: 0, endColumn: 5, tokenType: "keyword" },
  ];
  lineLengthsRequests = 0;
  linesRequests = 0;
  syntaxRequests: [number, number][] = [];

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
    this.lineLengthsRequests += 1;
    const lengths: number[] = [];
    for (let line = startLine; line <= endLine; line++) {
      lengths.push(this.getLineLength(line));
    }
    return lengths;
  }

  getLines(startLine: number, endLine: number): string[] {
    this.linesRequests += 1;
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
    return this.syntaxStatus;
  }

  dispose() {
    this.modified = false;
  }
}

const managers: EditorStateManager[] = [];
let engine: FakeEditorEngine;
let manager: EditorStateManager;
let resources: SkiaRendererResources;

function render() {
  return createEditorPictures(manager, resources, 400, 300, 1, 2, 0);
}

beforeEach(() => {
  mockedCreateEditorEngine.mockReset();
  mockedCreatePicture.mockClear();
  engine = new FakeEditorEngine();
  mockedCreateEditorEngine.mockReturnValue(engine as unknown as EditorEngine);
  manager = new EditorStateManager();
  managers.push(manager);
  manager.setViewport(400, 300);
  resources = createRendererResources({
    matchFamilyStyle: jest.fn(() => null),
  } as never);
  manager.setCharWidth(resources.charWidth);
  manager.loadContent("const a = 1;\nconst b = 2;");
});

afterEach(() => {
  for (const m of managers.splice(0)) m.dispose();
  disposeRendererResources(resources);
  jest.useRealTimers();
  setEmojiCells(2);
});

describe("SkiaRenderer caching", () => {
  test("reuses content and window data when only selection or cursor changes", () => {
    const first = render();
    expect(first.contentChanged).toBe(true);
    expect(first.selectionChanged).toBe(true);
    expect(first.overlayChanged).toBe(true);
    expect(first.gutterChanged).toBe(true);

    const lengthRequests = engine.lineLengthsRequests;
    const lineRequests = engine.linesRequests;
    const syntaxRequests = engine.syntaxRequests.length;

    manager.selection = {
      startLine: 1,
      startColumn: 0,
      endLine: 1,
      endColumn: 5,
    };
    const second = render();
    expect(second.contentPicture).toBe(first.contentPicture);
    expect(second.gutterPicture).toBe(first.gutterPicture);
    expect(second.selectionPicture).not.toBe(first.selectionPicture);
    expect(second.overlayPicture).not.toBe(first.overlayPicture);
    expect(second.contentChanged).toBe(false);
    expect(second.selectionChanged).toBe(true);
    expect(second.overlayChanged).toBe(true);
    expect(second.gutterChanged).toBe(false);
    expect(engine.lineLengthsRequests).toBe(lengthRequests);
    expect(engine.linesRequests).toBe(lineRequests);
    expect(engine.syntaxRequests.length).toBe(syntaxRequests);

    const third = render();
    expect(third.contentPicture).toBe(second.contentPicture);
    expect(third.selectionPicture).toBe(second.selectionPicture);
    expect(third.overlayPicture).toBe(second.overlayPicture);
    expect(
      third.contentChanged ||
        third.selectionChanged ||
        third.overlayChanged ||
        third.gutterChanged,
    ).toBe(false);

    manager.selection = null;
    const cleared = render();
    manager.cursorColumn = 3;
    const movedInLine = render();
    expect(movedInLine.contentPicture).toBe(cleared.contentPicture);
    expect(movedInLine.selectionPicture).toBe(cleared.selectionPicture);
    expect(movedInLine.overlayPicture).toBe(cleared.overlayPicture);
    expect(
      movedInLine.contentChanged ||
        movedInLine.selectionChanged ||
        movedInLine.overlayChanged ||
        movedInLine.gutterChanged,
    ).toBe(false);
    expect(engine.lineLengthsRequests).toBe(lengthRequests);
    expect(engine.linesRequests).toBe(lineRequests);
    expect(engine.syntaxRequests.length).toBe(syntaxRequests);
  });

  test("keeps separate warm caches per document when switching documents", () => {
    const secondEngine = new FakeEditorEngine();
    secondEngine.loadContent("const c = 3;\nconst d = 4;");
    mockedCreateEditorEngine.mockReturnValueOnce(secondEngine as unknown as EditorEngine);
    const second = new EditorStateManager();
    managers.push(second);
    second.setViewport(400, 300);
    second.setCharWidth(resources.charWidth);
    second.loadContent("const c = 3;\nconst d = 4;");

    const first = render();
    const secondRender = createEditorPictures(second, resources, 400, 300, 1, 2, 0);
    expect(secondRender.contentChanged).toBe(true);
    expect(secondRender.contentPicture).not.toBe(first.contentPicture);

    const lengthRequests = engine.lineLengthsRequests;
    const lineRequests = engine.linesRequests;
    const syntaxRequests = engine.syntaxRequests.length;

    const firstAgain = render();
    expect(firstAgain.contentPicture).toBe(first.contentPicture);
    expect(firstAgain.selectionPicture).toBe(first.selectionPicture);
    expect(firstAgain.overlayPicture).toBe(first.overlayPicture);
    expect(firstAgain.gutterPicture).toBe(first.gutterPicture);
    expect(
      firstAgain.contentChanged ||
        firstAgain.selectionChanged ||
        firstAgain.overlayChanged ||
        firstAgain.gutterChanged,
    ).toBe(false);
    expect(engine.lineLengthsRequests).toBe(lengthRequests);
    expect(engine.linesRequests).toBe(lineRequests);
    expect(engine.syntaxRequests.length).toBe(syntaxRequests);

    const secondAgain = createEditorPictures(second, resources, 400, 300, 1, 2, 0);
    expect(secondAgain.contentPicture).toBe(secondRender.contentPicture);
    expect(secondAgain.selectionPicture).toBe(secondRender.selectionPicture);
    expect(secondAgain.overlayPicture).toBe(secondRender.overlayPicture);
    expect(secondAgain.gutterPicture).toBe(secondRender.gutterPicture);
    expect(
      secondAgain.contentChanged ||
        secondAgain.selectionChanged ||
        secondAgain.overlayChanged ||
        secondAgain.gutterChanged,
    ).toBe(false);
  });

  test("rebuilds the text layer and refetches lines after a content edit", () => {
    const first = render();
    const lengthRequests = engine.lineLengthsRequests;
    const lineRequests = engine.linesRequests;
    const syntaxRequests = engine.syntaxRequests.length;

    manager.insertAtCursor("x");
    const second = render();

    expect(second.contentChanged).toBe(true);
    expect(second.contentPicture).not.toBe(first.contentPicture);
    expect(engine.lineLengthsRequests).toBe(lengthRequests + 1);
    expect(engine.linesRequests).toBe(lineRequests + 1);
    expect(engine.syntaxRequests.length).toBe(syntaxRequests + 1);
  });

  test("freezes syntax tokens during backspace bursts and refetches once after idle", () => {
    jest.useFakeTimers();
    const first = render();
    const initialSyntaxRequests = engine.syntaxRequests.length;
    expect(initialSyntaxRequests).toBe(1);

    manager.setCursor(2, 12);
    manager.backspace();
    const duringFirst = render();
    expect(duringFirst.contentChanged).toBe(true);
    expect(duringFirst.contentPicture).not.toBe(first.contentPicture);
    expect(engine.syntaxRequests).toHaveLength(initialSyntaxRequests);

    manager.backspace();
    const duringSecond = render();
    expect(duringSecond.contentChanged).toBe(true);
    expect(engine.syntaxRequests).toHaveLength(initialSyntaxRequests);

    jest.advanceTimersByTime(SYNTAX_DELETION_BURST_IDLE_MS - 1);
    const stillDuring = render();
    expect(stillDuring.contentChanged).toBe(false);
    expect(engine.syntaxRequests).toHaveLength(initialSyntaxRequests);

    jest.advanceTimersByTime(1);
    const afterIdle = render();
    expect(afterIdle.contentChanged).toBe(true);
    expect(engine.syntaxRequests).toHaveLength(initialSyntaxRequests + 1);
  });

  test("refreshes syntax colors without refetching unchanged line text", () => {
    const first = render();
    const lengthRequests = engine.lineLengthsRequests;
    const lineRequests = engine.linesRequests;
    const syntaxRequests = engine.syntaxRequests.length;

    engine.syntaxStatus = 2;
    engine.syntaxTokens = [
      { line: 1, startColumn: 0, endColumn: 9, tokenType: "keyword" },
    ];
    manager.syncSyntaxRefreshTimer();
    const second = render();

    expect(second.contentChanged).toBe(true);
    expect(second.contentPicture).not.toBe(first.contentPicture);
    expect(second.selectionChanged).toBe(false);
    expect(second.overlayChanged).toBe(false);
    expect(engine.lineLengthsRequests).toBe(lengthRequests);
    expect(engine.linesRequests).toBe(lineRequests);
    expect(engine.syntaxRequests.length).toBe(syntaxRequests + 1);
  });
});

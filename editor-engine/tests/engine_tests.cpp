#include "HybridEditorEngine.hpp"

#include <algorithm>
#include <chrono>
#include <iostream>
#include <random>
#include <string>
#include <thread>
#include <utility>
#include <vector>

namespace facebook::jsi {
NativeState::~NativeState() = default;
}

namespace margelo::nitro {
HybridObject::HybridObject(const char*) {}
HybridObject::~HybridObject() = default;
void HybridObject::loadHybridMethods() {}
std::shared_ptr<HybridObject> HybridObject::shared() { return nullptr; }
bool HybridObject::equals(const std::shared_ptr<HybridObject>&) { return false; }
std::string HybridObject::toString() { return "stub"; }
}

namespace margelo::nitro::editorengine {
void HybridEditorEngineSpec::loadHybridMethods() {}
}

using namespace margelo::nitro::editorengine;

static int failures = 0;

#define CHECK(cond)                                                                \
  do {                                                                             \
    if (!(cond)) {                                                                 \
      std::cerr << "FAIL: " #cond << " at " << __FILE__ << ":" << __LINE__ << "\n"; \
      failures++;                                                                  \
    }                                                                              \
  } while (0)

#define FUZZ_CHECK(cond, msg)                                                      \
  do {                                                                             \
    if (!(cond)) {                                                                 \
      std::cerr << "FAIL: " << msg << " at " << __FILE__ << ":" << __LINE__ << "\n"; \
      failures++;                                                                  \
      if (failures > 20) return;                                                   \
    }                                                                              \
  } while (0)

static bool waitForSyntaxStatus(
    HybridEditorEngine& engine,
    double expected,
    int maxMs = 5000) {
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(maxMs);
  while (engine.getSyntaxStatus() != expected &&
         std::chrono::steady_clock::now() < deadline) {
    std::this_thread::sleep_for(std::chrono::milliseconds(5));
  }
  return engine.getSyntaxStatus() == expected;
}

static std::vector<std::string> referenceLines(const std::string& text) {
  std::vector<std::string> lines;
  size_t start = 0;
  while (true) {
    const size_t nl = text.find('\n', start);
    const size_t end = nl == std::string::npos ? text.size() : nl;
    size_t lineEnd = end;
    if (lineEnd > start && text[lineEnd - 1] == '\r') lineEnd--;
    lines.push_back(text.substr(start, lineEnd - start));
    if (nl == std::string::npos) break;
    start = nl + 1;
  }
  return lines;
}

static void runCoreTests() {
  HybridEditorEngine e;
  e.loadContent("hello world\nsecond line\nthird");
  CHECK(e.getLineCount() == 3);
  CHECK(e.getLine(1) == "hello world");
  CHECK(e.getLine(3) == "third");
  CHECK(e.clampPosition(2, 6).column == 6);

  // Replace with an identical text/range must be a canonical no-op.
  CHECK(!e.getModified());
  CursorPosition p = e.replaceText(TextRange{2, 5, 2, 5}, "");
  CHECK(p.line == 2 && p.column == 5);
  CHECK(!e.getModified());
  CHECK(e.getUndoRedoState().canUndo == false);

  // Clamping snaps out of the middle of a surrogate pair.
  e.loadContent("a😀b");
  CHECK(e.getCharacterCount() == 4);
  CHECK(e.clampPosition(1, 2).column == 1);
  CHECK(e.clampPosition(1, 3).column == 3);

  // Word range at an emoji must be canonical.
  TextRange wr = e.getWordRangeAtPosition(1, 2);
  CHECK(wr.startLine == 1 && wr.endLine == 1 &&
        wr.startColumn == wr.endColumn && wr.startColumn == 1);

  // Out-of-range indentation is a no-op.
  e.loadContent("one\ntwo");
  e.indentLine(99);
  CHECK(e.getContent() == "one\ntwo");
  CHECK(!e.getModified());

  // Consecutive typing coalesces into one undo step.
  e.loadContent("abc");
  e.insertText(1, 3, "d");
  e.insertText(1, 4, "e");
  e.insertText(1, 5, "f");
  CHECK(e.getContent() == "abcdef");
  auto st = e.getUndoRedoState();
  CHECK(st.undoCount == 1);
  auto u = e.undo();
  CHECK(u.has_value() && u->line == 1 && u->column == 3);
  CHECK(e.getContent() == "abc");
  auto r = e.redo();
  CHECK(r.has_value() && r->column == 6);
  CHECK(e.getContent() == "abcdef");

  // Modified status tracks content equality with the saved baseline, not edit count.
  e.loadContent("alpha");
  CHECK(!e.getModified());
  e.insertText(1, 5, "\n");
  CHECK(e.getModified());
  e.deleteText(TextRange{1, 5, 2, 0});
  CHECK(e.getContent() == "alpha");
  CHECK(!e.getModified());
  CHECK(!e.getDocumentInfo().modified);
  CHECK(e.undo().has_value()); // undo delete -> alpha\n
  CHECK(e.getContent() == "alpha\n");
  CHECK(e.getModified());
  CHECK(e.redo().has_value()); // redo delete -> alpha (saved baseline)
  CHECK(e.getContent() == "alpha");
  CHECK(!e.getModified());
  CHECK(e.undo().has_value());
  CHECK(e.undo().has_value()); // undo insert -> alpha
  CHECK(!e.getModified());

  // Same-length replacement that restores the baseline also clears modified.
  e.loadContent("abc");
  e.replaceText(TextRange{1, 1, 1, 2}, "x");
  CHECK(e.getContent() == "axc");
  CHECK(e.getModified());
  e.replaceText(TextRange{1, 1, 1, 2}, "b");
  CHECK(e.getContent() == "abc");
  CHECK(!e.getModified());

  // Long same-length replacements update the fingerprint incrementally and
  // stay correct across markSaved and undo/redo.
  e.loadContent(std::string(10000, 'a'));
  e.replaceText(TextRange{1, 5000, 1, 5001}, "b");
  CHECK(e.getModified());
  e.replaceText(TextRange{1, 5000, 1, 5001}, "c");
  CHECK(e.getModified());
  e.replaceText(TextRange{1, 5000, 1, 5001}, "a");
  CHECK(!e.getModified());
  e.replaceText(TextRange{1, 0, 1, 1}, "z");
  e.markSaved();
  CHECK(!e.getModified());
  e.replaceText(TextRange{1, 0, 1, 1}, "a");
  CHECK(e.getModified());
  e.replaceText(TextRange{1, 0, 1, 1}, "z");
  CHECK(!e.getModified());
  CHECK(e.undo().has_value());
  CHECK(e.getModified());
  CHECK(e.redo().has_value());
  CHECK(!e.getModified());

  // markSaved advances the baseline and undo/redo stay consistent with it.
  e.loadContent("base");
  e.insertText(1, 4, "!");
  e.markSaved();
  CHECK(!e.getModified());
  e.insertText(1, 0, "?");
  CHECK(e.getContent() == "?base!");
  CHECK(e.getModified());
  CHECK(e.undo().has_value());
  CHECK(e.getContent() == "base!");
  CHECK(!e.getModified());
  CHECK(e.undo().has_value());
  CHECK(e.getContent() == "base");
  CHECK(e.getModified());
  CHECK(e.redo().has_value());
  CHECK(e.getContent() == "base!");
  CHECK(!e.getModified());

  // applyEdits is grouped as one undo step.
  e.loadContent("one\ntwo");
  e.applyEdits({
      EditOperation{TextRange{1, 0, 1, 3}, "ONE"},
      EditOperation{TextRange{2, 0, 2, 3}, "TWO"},
  });
  CHECK(e.getContent() == "ONE\nTWO");
  CHECK(e.getUndoRedoState().undoCount == 1);
  e.undo();
  CHECK(e.getContent() == "one\ntwo");
  CHECK(!e.getModified());

  // CRLF detection and newline normalization on insert.
  e.loadContent("a\r\nb");
  CHECK(e.getLineEnding() == LineEnding::CRLF);
  CHECK(e.getLine(1) == "a");
  CHECK(e.getLine(2) == "b");
  CHECK(e.getLineLength(1) == 1);
  e.insertText(1, 1, "\n");
  CHECK(e.getContent() == "a\r\n\r\nb");
  CHECK(e.getLineCount() == 3);

  // Large-document background parse adoption and dirty-tree catch-up.
  std::string big;
  big.reserve(80000);
  for (int i = 0; i < 4000; ++i) big += "const value = 123;\n";
  big += "function target() { return value; }\n";
  e.loadContent(big);
  CHECK(e.getSyntaxStatus() == 1.0 || e.getSyntaxStatus() == 2.0);
  CHECK(waitForSyntaxStatus(e, 2.0));
  auto tokens = e.getSyntaxTokens(1, 5);
  CHECK(!tokens.empty());
  CHECK(e.getSyntaxStatus() == 0.0);

  const double lastLine = e.getLineCount();
  e.insertText(lastLine, 0, "let z = 1;\n");
  (void)e.getSyntaxTokens(lastLine, lastLine + 2);
  if (e.getSyntaxStatus() != 0.0) {
    CHECK(waitForSyntaxStatus(e, 2.0));
  }
  auto tokens2 = e.getSyntaxTokens(lastLine, lastLine + 2);
  CHECK(!tokens2.empty());
  CHECK(e.getSyntaxStatus() == 0.0);
}

static void runPieceTableTests() {
  const std::string longLine(40, 'x');
  const std::string base = "first\r\nsecond\n" + longLine + "\r\nlast\n";
  PieceTable table(base);
  table.insert(1, "XY");
  table.insert(base.size() + 2, "zz");

  const std::string full = table.getText();
  const auto expected = referenceLines(full);
  const size_t lineCount = static_cast<size_t>(table.lineCount());
  CHECK(expected.size() == lineCount);

  auto bounds = table.getLineByteBoundsRange(0, lineCount - 1);
  CHECK(bounds.size() == lineCount);
  auto lines = table.getLinesFromBounds(bounds);
  auto capped = table.getLinesFromBounds(bounds, 8);
  CHECK(lines.size() == lineCount && capped.size() == lineCount);
  for (size_t i = 0; i < lineCount; ++i) {
    CHECK(lines[i] == expected[i]);
    CHECK(lines[i] == table.getRange(bounds[i].first, bounds[i].second));
    CHECK(capped[i] == (expected[i].size() > 8 ? std::string() : expected[i]));
  }

  for (size_t start = 0; start < lineCount; ++start) {
    for (size_t end = start; end < lineCount; ++end) {
      auto rangeBounds = table.getLineByteBoundsRange(start, end);
      auto rangeLines = table.getLinesFromBounds(rangeBounds);
      CHECK(rangeLines.size() == rangeBounds.size());
      for (size_t i = 0; i < rangeLines.size(); ++i) {
        CHECK(rangeLines[i] == expected[start + i]);
      }
    }
  }
}

static void runSyntaxTests() {
  HybridEditorEngine e;
  e.loadContent("const x = 1;\r\nconst y = \"hé😀\";\r\n\r\nreturn x;\r\n");
  auto tokens = e.getSyntaxTokens(1, 5);
  CHECK(!tokens.empty());
  bool sawKeyword = false;
  bool sawString = false;
  bool sawNumber = false;
  bool checkedString = false;
  for (const auto& token : tokens) {
    CHECK(token.line >= 1 && token.line <= 5);
    if (token.tokenType == "keyword") sawKeyword = true;
    if (token.tokenType == "string") sawString = true;
    if (token.tokenType == "number") sawNumber = true;
    if (token.line == 2 && token.tokenType == "string") {
      CHECK(token.startColumn == 10 && token.endColumn == 16);
      checkedString = true;
    }
  }
  CHECK(sawKeyword && sawString && sawNumber);
  CHECK(checkedString);

  e.insertText(2, 0, "let z = 2;\n");
  auto afterEdit = e.getSyntaxTokens(1, 6);
  CHECK(!afterEdit.empty());
  bool sawSecondKeyword = false;
  for (const auto& token : afterEdit) {
    if (token.line == 2 && token.tokenType == "keyword") sawSecondKeyword = true;
  }
  CHECK(sawSecondKeyword);

  // Oversized lines are skipped without preventing tokenization of later lines.
  const std::string bigLine(20000, 'a');
  e.loadContent(bigLine + "\nconst ok = 42;\n");
  auto oversized = e.getSyntaxTokens(1, 2);
  CHECK(!oversized.empty());
  bool sawOk = false;
  for (const auto& token : oversized) {
    CHECK(token.line == 2);
    if (token.startColumn == 6) sawOk = true;
  }
  CHECK(sawOk);

  // Fallback tokenizer path (> MAX_PARSE_BYTES) avoids copying an oversized line.
  const std::string hugeLine(2 * 1024 * 1024 + 16, 'b');
  e.loadContent(hugeLine + "\nconst fallback = 7;\n");
  auto fallback = e.getSyntaxTokens(1, 2);
  CHECK(!fallback.empty());
  bool sawFallbackKeyword = false;
  for (const auto& token : fallback) {
    CHECK(token.line == 2);
    if (token.tokenType == "keyword") sawFallbackKeyword = true;
  }
  CHECK(sawFallbackKeyword);

  // Selectable grammars: JSON uses the bundled Tree-sitter grammar and query.
  HybridEditorEngine json;
  CHECK(json.getLanguage() == SyntaxLanguage::JAVASCRIPT);
  json.setLanguage(SyntaxLanguage::JSON);
  CHECK(json.getLanguage() == SyntaxLanguage::JSON);
  json.loadContent("{\n  \"name\": \"editor\",\n  \"count\": 42,\n  \"ok\": true,\n  \"none\": null\n}");
  auto jsonTokens = json.getSyntaxTokens(1, 6);
  bool sawJsonProperty = false;
  bool sawJsonString = false;
  bool sawJsonNumber = false;
  bool sawJsonBool = false;
  for (const auto& token : jsonTokens) {
    if (token.tokenType == "property") sawJsonProperty = true;
    if (token.tokenType == "string") sawJsonString = true;
    if (token.tokenType == "number") sawJsonNumber = true;
    if (token.tokenType == "keyword") sawJsonBool = true;
  }
  CHECK(sawJsonProperty && sawJsonString && sawJsonNumber && sawJsonBool);

  // Switching language reparses with the new grammar.
  json.setLanguage(SyntaxLanguage::JAVASCRIPT);
  json.loadContent("let answer = 7;");
  auto switched = json.getSyntaxTokens(1, 1);
  bool sawSwitchedKeyword = false;
  for (const auto& token : switched) {
    if (token.tokenType == "keyword") sawSwitchedKeyword = true;
  }
  CHECK(sawSwitchedKeyword);
}

struct TextModel {
  std::string text;

  size_t lineCount() const {
    return static_cast<size_t>(std::count(text.begin(), text.end(), '\n')) + 1;
  }

  std::pair<size_t, size_t> lineBounds(size_t lineIndex) const {
    size_t start = 0;
    for (size_t line = 0; line < lineIndex; ++line) {
      const size_t pos = text.find('\n', start);
      if (pos == std::string::npos) return {text.size(), text.size()};
      start = pos + 1;
    }
    const size_t end = text.find('\n', start);
    return {start, end == std::string::npos ? text.size() : end};
  }

  std::string line(size_t lineIndex) const {
    if (lineIndex >= lineCount()) return "";
    auto [start, end] = lineBounds(lineIndex);
    return text.substr(start, end - start);
  }

  size_t offset(size_t line1Based, size_t column) const {
    const size_t lineIndex =
        std::min(line1Based ? line1Based - 1 : 0, lineCount() - 1);
    auto [start, end] = lineBounds(lineIndex);
    return std::min(start + column, end);
  }

  void insert(size_t line1Based, size_t column, const std::string& value) {
    text.insert(offset(line1Based, column), value);
  }

  void erase(size_t l1, size_t c1, size_t l2, size_t c2) {
    size_t start = offset(l1, c1);
    size_t end = offset(l2, c2);
    if (end < start) std::swap(start, end);
    if (start < end) text.erase(start, end - start);
  }

  void replace(size_t l1, size_t c1, size_t l2, size_t c2, const std::string& value) {
    size_t start = offset(l1, c1);
    size_t end = offset(l2, c2);
    if (end < start) std::swap(start, end);
    if (end > start) text.erase(start, end - start);
    text.insert(start, value);
  }
};

static void runSearchAndUnicodeTests() {
  HybridEditorEngine e;

  // Unicode word ranges: accented Latin, combining marks, CJK, Cyrillic.
  e.loadContent("café caféine 日本語 e\u0301x foo—bar");
  TextRange cafe = e.getWordRangeAtPosition(1, 2);
  CHECK(cafe.startColumn == 0 && cafe.endColumn == 4);
  TextRange combine = e.getWordRangeAtPosition(1, 17);
  CHECK(combine.startLine == 1 && combine.endLine == 1 &&
        combine.startColumn == 17 && combine.endColumn == 20);
  TextRange emDash = e.getWordRangeAtPosition(1, 24);
  CHECK(emDash.startColumn == emDash.endColumn);
  e.loadContent("日本語 test");
  TextRange cjk = e.getWordRangeAtPosition(1, 1);
  CHECK(cjk.startColumn == 0 && cjk.endColumn == 3);
  e.loadContent("привет мир");
  TextRange cyrillic = e.getWordRangeAtPosition(1, 3);
  CHECK(cyrillic.startColumn == 0 && cyrillic.endColumn == 6);
  e.loadContent("e\u0301x");
  TextRange combining = e.getWordRangeAtPosition(1, 0);
  CHECK(combining.startColumn == 0 && combining.endColumn == 3);
  std::string longWord(1000, 'a');
  e.loadContent("!" + longWord + "?");
  TextRange longRange = e.getWordRangeAtPosition(1, 500);
  CHECK(longRange.startLine == 1 && longRange.endLine == 1 &&
        longRange.startColumn == 1 && longRange.endColumn == 1001);

  // Whole-word literal search must respect Unicode word boundaries.
  e.loadContent("café caféine 😀café café");
  auto whole = e.findText("café", true, true, false);
  CHECK(whole.size() == 3);
  CHECK(whole[0].match == "café" && whole[1].match == "café" && whole[2].match == "café");
  CHECK(whole[0].range.endColumn == 4);
  e.loadContent("😀 café");
  CHECK(e.findText("café", true, true, false).size() == 1);

  // Safe regex: UTF-8 aware dot, anchors, alternation priority, lazy repeats, classes.
  e.loadContent("café");
  auto dotMatch = e.findText("caf.", true, false, true);
  CHECK(dotMatch.size() == 1 && dotMatch[0].match == "café");
  e.loadContent("foo\nbar\nfoo\n");
  auto anchors = e.findText("^foo$", true, false, true);
  CHECK(anchors.size() == 2);
  CHECK(anchors[0].range.startLine == 1 && anchors[1].range.startLine == 3);
  e.loadContent("foobar");
  auto alt = e.findText("foo|foobar", true, false, true);
  CHECK(alt.size() == 1 && alt[0].match == "foo");
  e.loadContent("aaa");
  auto lazy = e.findText("a+?", true, false, true);
  CHECK(lazy.size() == 3);
  auto greedy = e.findText("a+", true, false, true);
  CHECK(greedy.size() == 1 && greedy[0].match == "aaa");
  e.loadContent("x123y 45");
  auto cls = e.findText("[0-9]+", true, false, true);
  CHECK(cls.size() == 2 && cls[0].match == "123" && cls[1].match == "45");
  e.loadContent("café");
  auto ci = e.findText("CAFÉ", false, false, true);
  CHECK(ci.size() == 1);
  e.loadContent("cat scatter cat");
  auto wordBoundary = e.findText("\\bcat\\b", true, false, true);
  CHECK(wordBoundary.size() == 2);
  e.loadContent("foo\r\nbar\r\n");
  auto crlfAnchor = e.findText("^foo$", true, false, true);
  CHECK(crlfAnchor.size() == 1 && crlfAnchor[0].match == "foo");
  std::string repeatedPairs;
  for (int i = 0; i < 300; ++i) repeatedPairs += "ab";
  e.loadContent(repeatedPairs);
  auto groupedRepeat = e.findText("(ab){300}", true, false, true);
  CHECK(groupedRepeat.size() == 1 && groupedRepeat[0].match.size() == 600);
  auto repeatedChoice = e.findText("(a|b){600}", true, false, true);
  CHECK(repeatedChoice.size() == 1 && repeatedChoice[0].match.size() == 600);
  auto zeroWidth = safe_regex::findMatches("^", "a\nb", true, 10);
  CHECK(zeroWidth.size() == 2 && zeroWidth[0].startByte == 0 &&
        zeroWidth[0].endByte == 0 && zeroWidth[1].startByte == 2 &&
        zeroWidth[1].endByte == 2);
  e.loadContent("a\nb");
  CHECK(e.findAndReplace("^", "// ", true, false, true) == 2.0);
  CHECK(e.getContent() == "// a\n// b");

  // Unsupported constructs fail closed instead of falling back to std::regex.
  e.loadContent("foobar");
  CHECK(e.findText("foo(?=bar)", true, false, true).empty());

  // Regex replace works with normalized inserts.
  e.loadContent("a12b345");
  CHECK(e.findAndReplace("\\d+", "N", true, false, true) == 2.0);
  CHECK(e.getContent() == "aNbN");
  CHECK(e.undo().has_value());
  CHECK(e.getContent() == "a12b345");

  // Catastrophic backtracking is bounded by the step budget and stays fast.
  std::string redos(50000, 'a');
  redos.push_back('!');
  e.loadContent(redos);
  const auto start = std::chrono::steady_clock::now();
  auto bounded = e.findText("(a+)+$", true, false, true);
  const auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(
      std::chrono::steady_clock::now() - start);
  CHECK(bounded.empty());
  CHECK(elapsed.count() < 2000);
}

static void runBackgroundSyntaxTests() {
  {
    HybridEditorEngine e;
    e.loadContent("class A {\n  foo() {}\n}\n");
    const double initialStatus = e.getSyntaxStatus();
    // Parsing is background-only, including documents below the old 64 KB
    // synchronous threshold. Never returns idle with a synchronously built tree.
    CHECK(initialStatus == 1.0 || initialStatus == 2.0);
    CHECK(waitForSyntaxStatus(e, 2.0));
    auto tokens = e.getSyntaxTokens(2, 2);
    bool sawProperty = false;
    for (const auto& token : tokens) {
      if (token.line == 2 && token.startColumn == 2 && token.endColumn == 5 &&
          token.tokenType == "property") {
        sawProperty = true;
      }
    }
    // The fallback tokenizer labels `foo()` as function; property proves the
    // background Tree-sitter tree was adopted.
    CHECK(sawProperty);
    CHECK(e.getSyntaxStatus() == 0.0);

    e.replaceText(TextRange{2, 2, 2, 5}, "bar");
    e.insertText(1, 0, "// head\n");
    CHECK(waitForSyntaxStatus(e, 2.0));
    auto updated = e.getSyntaxTokens(1, 3);
    bool sawComment = false;
    bool sawBarProperty = false;
    for (const auto& token : updated) {
      if (token.line == 1 && token.tokenType == "comment") sawComment = true;
      if (token.line == 3 && token.startColumn == 2 && token.endColumn == 5 &&
          token.tokenType == "property") {
        sawBarProperty = true;
      }
    }
    CHECK(sawComment);
    CHECK(sawBarProperty);
    CHECK(e.getSyntaxStatus() == 0.0);

    CHECK(e.findAndReplace("bar", "baz", true, false, false) == 1.0);
    CHECK(waitForSyntaxStatus(e, 2.0));
    auto replaced = e.getSyntaxTokens(3, 3);
    bool sawBazProperty = false;
    for (const auto& token : replaced) {
      if (token.line == 3 && token.startColumn == 2 && token.endColumn == 5 &&
          token.tokenType == "property") {
        sawBazProperty = true;
      }
    }
    CHECK(sawBazProperty);

    CHECK(e.undo().has_value());
    CHECK(waitForSyntaxStatus(e, 2.0));
    auto undone = e.getSyntaxTokens(3, 3);
    bool sawBarAgain = false;
    for (const auto& token : undone) {
      if (token.line == 3 && token.startColumn == 2 && token.endColumn == 5 &&
          token.tokenType == "property") {
        sawBarAgain = true;
      }
    }
    CHECK(sawBarAgain);

    CHECK(e.redo().has_value());
    CHECK(waitForSyntaxStatus(e, 2.0));
    auto redone = e.getSyntaxTokens(3, 3);
    bool sawBazAgain = false;
    for (const auto& token : redone) {
      if (token.line == 3 && token.startColumn == 2 && token.endColumn == 5 &&
          token.tokenType == "property") {
        sawBazAgain = true;
      }
    }
    CHECK(sawBazAgain);
  }

  {
    // Shrinking from above the syntax size cap must reconstruct the worker's
    // snapshot from queued edit deltas, not a synchronous full-document getText.
    HybridEditorEngine e;
    const size_t hugeLen = SyntaxEngine::MAX_PARSE_BYTES + 128;
    std::string huge(hugeLen, 'a');
    e.loadContent(huge + "\nconst ok = 1;\n");
    CHECK(e.getSyntaxStatus() == 0.0);
    e.deleteText(TextRange{1, 0, 1, static_cast<double>(hugeLen)});
    CHECK(e.getContent() == "\nconst ok = 1;\n");
    CHECK(e.getSyntaxStatus() == 1.0 || e.getSyntaxStatus() == 2.0);
    CHECK(waitForSyntaxStatus(e, 2.0));
    auto tokens = e.getSyntaxTokens(2, 2);
    bool sawConst = false;
    bool sawNumber = false;
    for (const auto& token : tokens) {
      if (token.line == 2 && token.startColumn == 0 && token.endColumn == 5 &&
          token.tokenType == "keyword") {
        sawConst = true;
      }
      if (token.line == 2 && token.tokenType == "number") sawNumber = true;
    }
    CHECK(sawConst);
    CHECK(sawNumber);
  }

  {
    // Compaction is built on the worker and adopted by swapping a compacted
    // snapshot; the large append buffer is released off the edit path.
    HybridEditorEngine e;
    e.loadContent("x");
    std::string bloat(4 * 1024 * 1024 + 65536, 'a');
    e.insertText(1, 1, bloat);
    e.deleteText(TextRange{1, 1, 1, static_cast<double>(1 + bloat.size())});
    CHECK(e.getContent() == "x");

    const size_t memoryLimit = 10 * 1024 * 1024;
    size_t memoryAfter = e.getExternalMemorySize();
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
    while (memoryAfter >= memoryLimit &&
           std::chrono::steady_clock::now() < deadline) {
      (void)e.getContent();
      memoryAfter = e.getExternalMemorySize();
      std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    CHECK(e.getContent() == "x");
    CHECK(memoryAfter < memoryLimit);
  }
}

static void runFuzzTests() {
  std::mt19937 rng(1234567);
  auto rnd = [&](size_t n) -> size_t { return n == 0 ? 0 : (rng() % n); };
  const std::string alphabet = "abc  \n{}();=_$123";
  auto randomText = [&](size_t maxLen) {
    const size_t n = rnd(maxLen + 1);
    std::string result;
    for (size_t i = 0; i < n; ++i) result.push_back(alphabet[rnd(alphabet.size())]);
    return result;
  };

  HybridEditorEngine e;
  TextModel model;
  e.loadContent("");
  model.text = "";

  for (int step = 0; step < 6000; ++step) {
    const size_t lines = model.lineCount();
    const int op = static_cast<int>(rnd(100));
    if (op < 3) {
      std::string value = randomText(80);
      e.loadContent(value);
      model.text = value;
    } else if (op < 40) {
      const size_t line = 1 + rnd(lines);
      auto [start, end] = model.lineBounds(std::min(line - 1, lines - 1));
      const size_t column = rnd((end - start) + 3);
      const std::string value = randomText(10);
      e.insertText(line, column, value);
      model.insert(line, column, value);
    } else if (op < 60) {
      const size_t l1 = 1 + rnd(lines);
      const size_t l2 = 1 + rnd(lines);
      auto [a1, b1] = model.lineBounds(l1 - 1);
      auto [a2, b2] = model.lineBounds(l2 - 1);
      const size_t c1 = rnd((b1 - a1) + 2);
      const size_t c2 = rnd((b2 - a2) + 2);
      e.deleteText(TextRange{static_cast<double>(l1), static_cast<double>(c1),
                             static_cast<double>(l2), static_cast<double>(c2)});
      model.erase(l1, c1, l2, c2);
    } else if (op < 85) {
      const size_t l1 = 1 + rnd(lines);
      const size_t l2 = 1 + rnd(lines);
      auto [a1, b1] = model.lineBounds(l1 - 1);
      auto [a2, b2] = model.lineBounds(l2 - 1);
      const size_t c1 = rnd((b1 - a1) + 2);
      const size_t c2 = rnd((b2 - a2) + 2);
      const std::string value = randomText(10);
      e.replaceText(TextRange{static_cast<double>(l1), static_cast<double>(c1),
                              static_cast<double>(l2), static_cast<double>(c2)},
                    value);
      model.replace(l1, c1, l2, c2, value);
    } else if (op < 92) {
      const size_t l1 = 1 + rnd(lines);
      const size_t l2 = 1 + rnd(lines);
      auto [a1, b1] = model.lineBounds(l1 - 1);
      auto [a2, b2] = model.lineBounds(l2 - 1);
      const size_t c1 = rnd((b1 - a1) + 2);
      const size_t c2 = rnd((b2 - a2) + 2);
      const std::string value = randomText(8);
      e.applyEdits({EditOperation{
          TextRange{static_cast<double>(l1), static_cast<double>(c1),
                    static_cast<double>(l2), static_cast<double>(c2)},
          value,
      }});
      model.replace(l1, c1, l2, c2, value);
    } else {
      for (int q = 0; q < 3; ++q) {
        const size_t line = 1 + rnd(lines + 2);
        FUZZ_CHECK(e.getLineLength(line) == static_cast<double>(model.line(line - 1).size()),
                   "line length " << line);
        FUZZ_CHECK(e.getLine(line) == model.line(line - 1), "line text " << line);
        const size_t column = rnd(model.line(line - 1).size() + 4);
        const double offset = e.getOffsetAt(line, column);
        const size_t expectedOffset = model.offset(line, column);
        FUZZ_CHECK(offset == static_cast<double>(expectedOffset),
                   "offset line=" << line << " col=" << column
                                  << " got " << offset << " expected " << expectedOffset);
        CursorPosition pos = e.getPositionAt(offset);
        FUZZ_CHECK(e.getOffsetAt(pos.line, pos.column) == offset,
                   "offset roundtrip " << offset);
        CursorPosition clamped = e.clampPosition(line, column);
        FUZZ_CHECK(clamped.line >= 1 && clamped.line <= static_cast<double>(model.lineCount()),
                   "clamped line range");
        FUZZ_CHECK(clamped.column >= 0 &&
                       clamped.column <=
                           static_cast<double>(model.line(static_cast<size_t>(clamped.line) - 1).size()),
                   "clamped column range");
      }
      auto linesOut = e.getLines(1, lines + 5);
      FUZZ_CHECK(linesOut.size() == lines, "getLines size " << linesOut.size() << " vs " << lines);
      for (size_t i = 0; i < std::min(linesOut.size(), lines); ++i) {
        FUZZ_CHECK(linesOut[i] == model.line(i), "getLines content " << i);
      }
      auto lengths = e.getLineLengths(1, lines + 5);
      FUZZ_CHECK(lengths.size() == lines, "getLineLengths size");
      for (size_t i = 0; i < std::min(lengths.size(), lines); ++i) {
        FUZZ_CHECK(lengths[i] == static_cast<double>(model.line(i).size()),
                   "getLineLengths " << i);
      }
    }

    FUZZ_CHECK(e.getContent() == model.text, "content mismatch at step " << step);
    FUZZ_CHECK(e.getLineCount() == static_cast<double>(model.lineCount()),
               "lineCount mismatch at step " << step);
    FUZZ_CHECK(e.getCharacterCount() == static_cast<double>(model.text.size()),
               "characterCount mismatch at step " << step);
  }

  // Random undo/redo walk from a clean document.
  e.loadContent("base");
  model.text = "base";
  for (int i = 0; i < 30; ++i) {
    const size_t line = 1 + rnd(model.lineCount());
    auto [start, end] = model.lineBounds(line - 1);
    const size_t column = rnd((end - start) + 1);
    if (rnd(3) == 0) {
      const size_t endColumn = std::min(end - start, column + 1);
      e.deleteText(TextRange{static_cast<double>(line), static_cast<double>(column),
                             static_cast<double>(line), static_cast<double>(endColumn)});
      model.erase(line, column, line, endColumn);
    } else {
      const std::string value = "xy";
      e.insertText(line, column, value);
      model.insert(line, column, value);
    }
    FUZZ_CHECK(e.getContent() == model.text, "undo-walk setup " << i);
  }

  const std::string finalContent = model.text;
  int undoSteps = 0;
  while (true) {
    auto undoPos = e.undo();
    if (!undoPos) break;
    undoSteps++;
    FUZZ_CHECK(undoSteps <= 100, "undo runaway");
  }
  FUZZ_CHECK(e.getContent() == "base",
             "undo all returned to base, got: " << e.getContent());
  int redoSteps = 0;
  while (true) {
    auto redoPos = e.redo();
    if (!redoPos) break;
    redoSteps++;
    FUZZ_CHECK(redoSteps <= 100, "redo runaway");
  }
  FUZZ_CHECK(redoSteps == undoSteps, "redo count matches undo");
  FUZZ_CHECK(e.getContent() == finalContent, "redo all restores final");
}

int main() {
  std::cout << "Running core engine tests...\n";
  runCoreTests();
  std::cout << "Running piece-table range tests...\n";
  runPieceTableTests();
  std::cout << "Running syntax tokenization tests...\n";
  runSyntaxTests();
  std::cout << "Running search and Unicode tests...\n";
  runSearchAndUnicodeTests();
  std::cout << "Running background syntax and compaction tests...\n";
  runBackgroundSyntaxTests();
  std::cout << "Running randomized engine fuzz tests...\n";
  runFuzzTests();

  if (failures != 0) {
    std::cerr << failures << " test assertion(s) failed.\n";
    return 1;
  }
  std::cout << "All engine tests passed.\n";
  return 0;
}

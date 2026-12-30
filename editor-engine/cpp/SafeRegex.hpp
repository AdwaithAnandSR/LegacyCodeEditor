#pragma once

#include "UnicodeWord.hpp"

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <limits>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace margelo::nitro::editorengine::safe_regex {

struct Match {
    size_t startByte = 0;
    size_t endByte = 0;
};

struct ParseError {};

namespace detail {

enum class NodeKind {
    Empty,
    Literal,
    Dot,
    CharClass,
    AnchorStart,
    AnchorEnd,
    WordBoundary,
    NonWordBoundary,
    Concat,
    Alternate,
    Repeat,
};

struct Range {
    uint32_t lo;
    uint32_t hi;
};

struct CharSet {
    bool negated = false;
    std::vector<Range> ranges;

    bool containsRaw(uint32_t cp) const {
        for (const Range& r : ranges) {
            if (cp >= r.lo && cp <= r.hi) return true;
        }
        return false;
    }
};

struct Node {
    NodeKind kind = NodeKind::Empty;
    uint32_t literal = 0;
    CharSet charSet;
    std::vector<std::shared_ptr<Node>> children;
    size_t minRepeat = 1;
    size_t maxRepeat = 1;
    bool greedy = true;
};

inline uint32_t simpleLower(uint32_t cp) {
    if (cp >= 'A' && cp <= 'Z') return cp + 32;
    if ((cp >= 0x00C0 && cp <= 0x00D6) || (cp >= 0x00D8 && cp <= 0x00DE)) return cp + 32;
    if (cp >= 0x0391 && cp <= 0x03A1) return cp + 32;
    if (cp >= 0x03A3 && cp <= 0x03AB) return cp + 32;
    if (cp >= 0x0410 && cp <= 0x042F) return cp + 32;
    if (cp >= 0x0400 && cp <= 0x040F) return cp + 80;
    if (cp >= 0x0531 && cp <= 0x0556) return cp + 48;
    return cp;
}

inline uint32_t simpleUpper(uint32_t cp) {
    if (cp >= 'a' && cp <= 'z') return cp - 32;
    if ((cp >= 0x00E0 && cp <= 0x00F6) || (cp >= 0x00F8 && cp <= 0x00FE)) return cp - 32;
    if (cp >= 0x03B1 && cp <= 0x03C1) return cp - 32;
    if (cp >= 0x03C2 && cp <= 0x03CB) return cp == 0x03C2 ? 0x03A3 : cp - 32;
    if (cp >= 0x0430 && cp <= 0x044F) return cp - 32;
    if (cp >= 0x0450 && cp <= 0x045F) return cp - 80;
    if (cp >= 0x0561 && cp <= 0x0586) return cp - 48;
    return cp;
}

inline bool charSetMatches(const CharSet& set, uint32_t cp, bool caseInsensitive) {
    bool hit = set.containsRaw(cp);
    if (!hit && caseInsensitive) {
        const uint32_t lower = simpleLower(cp);
        const uint32_t upper = simpleUpper(cp);
        hit = (lower != cp && set.containsRaw(lower)) ||
              (upper != cp && set.containsRaw(upper));
    }
    return set.negated ? !hit : hit;
}

inline void addComplement(std::vector<Range>& ranges, uint32_t lo, uint32_t hi) {
    if (lo > 0) ranges.push_back(Range{0, lo - 1});
    if (hi < 0x10FFFF) ranges.push_back(Range{hi + 1, 0x10FFFF});
}

inline void appendComplementOfRanges(std::vector<Range>& target, const std::vector<Range>& base) {
    std::vector<Range> sorted = base;
    std::sort(sorted.begin(), sorted.end(), [](const Range& a, const Range& b) {
        return a.lo < b.lo || (a.lo == b.lo && a.hi < b.hi);
    });
    std::vector<Range> merged;
    for (const Range& r : sorted) {
        if (merged.empty() || r.lo > merged.back().hi + 1) {
            merged.push_back(r);
        } else {
            merged.back().hi = std::max(merged.back().hi, r.hi);
        }
    }
    uint32_t cursor = 0;
    for (const Range& r : merged) {
        if (r.lo > cursor) target.push_back(Range{cursor, r.lo - 1});
        if (r.hi >= 0x10FFFF) {
            cursor = 0x110000;
            break;
        }
        cursor = r.hi + 1;
    }
    if (cursor <= 0x10FFFF) target.push_back(Range{cursor, 0x10FFFF});
}

inline const std::vector<Range>& digitRanges() {
    static const std::vector<Range> ranges{{'0', '9'}};
    return ranges;
}

inline const std::vector<Range>& wordRanges() {
    static const std::vector<Range> ranges{
        {'0', '9'}, {'A', 'Z'}, {'_', '_'}, {'a', 'z'}};
    return ranges;
}

inline const std::vector<Range>& spaceRanges() {
    static const std::vector<Range> ranges{
        {0x09, 0x0D}, {' ', ' '}, {0xA0, 0xA0}, {0x1680, 0x1680},
        {0x2000, 0x200A}, {0x2028, 0x2029}, {0x202F, 0x202F},
        {0x205F, 0x205F}, {0x3000, 0x3000}};
    return ranges;
}

class Parser {
public:
    explicit Parser(const std::string& pattern) : pattern_(pattern) {}

    std::shared_ptr<Node> parse() {
        auto node = parseAlternation();
        if (pos_ != pattern_.size()) {
            throw ParseError{};
        }
        return node;
    }

private:
    const std::string& pattern_;
    size_t pos_ = 0;

    bool atEnd() const { return pos_ >= pattern_.size(); }
    char peek(size_t offset = 0) const {
        return pos_ + offset < pattern_.size() ? pattern_[pos_ + offset] : '\0';
    }

    uint32_t readCodePoint() {
        if (atEnd()) throw ParseError{};
        auto decoded = unicode_word::decodeAt(pattern_.data(), pattern_.size(), pos_);
        if (!decoded.valid || decoded.length == 0) throw ParseError{};
        pos_ += decoded.length;
        return decoded.codePoint;
    }

    std::shared_ptr<Node> makeLiteral(uint32_t cp) {
        auto node = std::make_shared<Node>();
        node->kind = NodeKind::Literal;
        node->literal = cp;
        return node;
    }

    std::shared_ptr<Node> makeClassNode(CharSet set) {
        auto node = std::make_shared<Node>();
        node->kind = NodeKind::CharClass;
        node->charSet = std::move(set);
        return node;
    }

    std::shared_ptr<Node> parseAlternation() {
        std::vector<std::shared_ptr<Node>> branches;
        branches.push_back(parseConcat());
        while (!atEnd() && peek() == '|') {
            ++pos_;
            branches.push_back(parseConcat());
        }
        if (branches.size() == 1) return branches.front();
        auto node = std::make_shared<Node>();
        node->kind = NodeKind::Alternate;
        node->children = std::move(branches);
        return node;
    }

    std::shared_ptr<Node> parseConcat() {
        std::vector<std::shared_ptr<Node>> parts;
        while (!atEnd() && peek() != ')' && peek() != '|') {
            parts.push_back(parseQuantified());
        }
        if (parts.empty()) {
            auto empty = std::make_shared<Node>();
            empty->kind = NodeKind::Empty;
            return empty;
        }
        if (parts.size() == 1) return parts.front();
        auto node = std::make_shared<Node>();
        node->kind = NodeKind::Concat;
        node->children = std::move(parts);
        return node;
    }

    bool startsValidQuantifier() const {
        if (atEnd()) return false;
        const char c = peek();
        if (c == '*' || c == '+' || c == '?') return true;
        if (c != '{') return false;
        size_t i = pos_ + 1;
        if (i >= pattern_.size() || pattern_[i] < '0' || pattern_[i] > '9') return false;
        while (i < pattern_.size() && pattern_[i] >= '0' && pattern_[i] <= '9') ++i;
        if (i < pattern_.size() && pattern_[i] == ',') {
            ++i;
            while (i < pattern_.size() && pattern_[i] >= '0' && pattern_[i] <= '9') ++i;
        }
        return i < pattern_.size() && pattern_[i] == '}';
    }

    size_t parseNumber() {
        size_t value = 0;
        while (pos_ < pattern_.size() && pattern_[pos_] >= '0' && pattern_[pos_] <= '9') {
            const size_t digit = static_cast<size_t>(pattern_[pos_] - '0');
            if (value > 100000) throw ParseError{};
            value = value * 10 + digit;
            ++pos_;
        }
        if (value > 100000) throw ParseError{};
        return value;
    }

    std::shared_ptr<Node> parseQuantified() {
        auto atom = parseAtom();
        if (!startsValidQuantifier()) return atom;
        size_t minRepeat = 1;
        size_t maxRepeat = 1;
        const char c = peek();
        if (c == '*') {
            ++pos_;
            minRepeat = 0;
            maxRepeat = std::numeric_limits<size_t>::max();
        } else if (c == '+') {
            ++pos_;
            minRepeat = 1;
            maxRepeat = std::numeric_limits<size_t>::max();
        } else if (c == '?') {
            ++pos_;
            minRepeat = 0;
            maxRepeat = 1;
        } else {
            ++pos_; // '{'
            minRepeat = parseNumber();
            if (peek() == ',') {
                ++pos_;
                if (peek() == '}') {
                    maxRepeat = std::numeric_limits<size_t>::max();
                } else {
                    maxRepeat = parseNumber();
                }
            } else {
                maxRepeat = minRepeat;
            }
            if (peek() != '}') throw ParseError{};
            ++pos_;
            if (maxRepeat < minRepeat) throw ParseError{};
        }

        bool greedy = true;
        if (peek() == '?') {
            greedy = false;
            ++pos_;
        }
        if (startsValidQuantifier()) throw ParseError{};

        auto repeat = std::make_shared<Node>();
        repeat->kind = NodeKind::Repeat;
        repeat->children.push_back(std::move(atom));
        repeat->minRepeat = minRepeat;
        repeat->maxRepeat = maxRepeat;
        repeat->greedy = greedy;
        return repeat;
    }

    std::shared_ptr<Node> parseAtom() {
        if (atEnd()) throw ParseError{};
        const char c = peek();
        if (c == '^') {
            ++pos_;
            auto node = std::make_shared<Node>();
            node->kind = NodeKind::AnchorStart;
            return node;
        }
        if (c == '$') {
            ++pos_;
            auto node = std::make_shared<Node>();
            node->kind = NodeKind::AnchorEnd;
            return node;
        }
        if (c == '.') {
            ++pos_;
            auto node = std::make_shared<Node>();
            node->kind = NodeKind::Dot;
            return node;
        }
        if (c == '(') {
            ++pos_;
            if (peek() == '?') {
                if (peek(1) == ':') {
                    pos_ += 2;
                } else {
                    // Lookaround, named captures and other advanced groups are not supported.
                    throw ParseError{};
                }
            }
            auto inner = parseAlternation();
            if (peek() != ')') throw ParseError{};
            ++pos_;
            return inner;
        }
        if (c == '[') return parseCharClass();
        if (c == '\\') return parseEscapeNode();
        if (c == ')') throw ParseError{};
        if (c == '*' || c == '+' || c == '?') throw ParseError{};
        return makeLiteral(readCodePoint());
    }

    void appendShorthand(std::vector<Range>& ranges, char escape, bool negated) const {
        const std::vector<Range>* base = nullptr;
        char lower = escape;
        if (escape >= 'A' && escape <= 'Z') lower = static_cast<char>(escape + 32);
        if (lower == 'd') base = &digitRanges();
        else if (lower == 'w') base = &wordRanges();
        else if (lower == 's') base = &spaceRanges();
        else throw ParseError{};
        if (negated) {
            appendComplementOfRanges(ranges, *base);
        } else {
            ranges.insert(ranges.end(), base->begin(), base->end());
        }
    }

    uint32_t parseHexDigits(size_t count) {
        if (pos_ + count > pattern_.size()) throw ParseError{};
        uint32_t value = 0;
        for (size_t i = 0; i < count; ++i) {
            const char c = pattern_[pos_++];
            uint32_t digit;
            if (c >= '0' && c <= '9') digit = static_cast<uint32_t>(c - '0');
            else if (c >= 'a' && c <= 'f') digit = static_cast<uint32_t>(c - 'a' + 10);
            else if (c >= 'A' && c <= 'F') digit = static_cast<uint32_t>(c - 'A' + 10);
            else throw ParseError{};
            value = (value << 4) | digit;
        }
        if (value > 0x10FFFF || (value >= 0xD800 && value <= 0xDFFF)) throw ParseError{};
        return value;
    }

    uint32_t parseEscapedCodePoint() {
        if (atEnd()) throw ParseError{};
        const char c = pattern_[pos_++];
        switch (c) {
            case 'n': return '\n';
            case 'r': return '\r';
            case 't': return '\t';
            case 'f': return '\f';
            case 'v': return '\v';
            case '0': return 0;
            case 'x': return parseHexDigits(2);
            case 'u': {
                if (peek() == '{') {
                    ++pos_;
                    uint32_t value = 0;
                    size_t digits = 0;
                    while (!atEnd() && peek() != '}') {
                        const char h = pattern_[pos_++];
                        uint32_t digit;
                        if (h >= '0' && h <= '9') digit = static_cast<uint32_t>(h - '0');
                        else if (h >= 'a' && h <= 'f') digit = static_cast<uint32_t>(h - 'a' + 10);
                        else if (h >= 'A' && h <= 'F') digit = static_cast<uint32_t>(h - 'A' + 10);
                        else throw ParseError{};
                        value = (value << 4) | digit;
                        if (++digits > 6 || value > 0x10FFFF) throw ParseError{};
                    }
                    if (digits == 0 || peek() != '}') throw ParseError{};
                    ++pos_;
                    if (value >= 0xD800 && value <= 0xDFFF) throw ParseError{};
                    return value;
                }
                return parseHexDigits(4);
            }
            default: {
                // Escaped literal: decode the (possibly multibyte) character after '\'.
                --pos_;
                return readCodePoint();
            }
        }
    }

    std::shared_ptr<Node> parseEscapeNode() {
        ++pos_; // consume '\'
        if (atEnd()) throw ParseError{};
        const char c = peek();
        if (c == 'd' || c == 'D' || c == 'w' || c == 'W' || c == 's' || c == 'S') {
            ++pos_;
            CharSet set;
            appendShorthand(set.ranges, c, c >= 'A' && c <= 'Z');
            return makeClassNode(std::move(set));
        }
        if (c == 'b' || c == 'B') {
            ++pos_;
            auto node = std::make_shared<Node>();
            node->kind = c == 'b' ? NodeKind::WordBoundary : NodeKind::NonWordBoundary;
            return node;
        }
        return makeLiteral(parseEscapedCodePoint());
    }

    struct ClassItem {
        bool isSingle = false;
        uint32_t single = 0;
        std::vector<Range> ranges;
    };

    ClassItem parseClassItem() {
        if (atEnd()) throw ParseError{};
        if (peek() == '\\') {
            ++pos_;
            if (atEnd()) throw ParseError{};
            const char c = peek();
            if (c == 'd' || c == 'D' || c == 'w' || c == 'W' || c == 's' || c == 'S') {
                ++pos_;
                ClassItem item;
                appendShorthand(item.ranges, c, c >= 'A' && c <= 'Z');
                return item;
            }
            if (c == 'b') {
                ++pos_;
                ClassItem item;
                item.isSingle = true;
                item.single = 0x08;
                return item;
            }
            uint32_t cp = parseEscapedCodePoint();
            ClassItem item;
            item.isSingle = true;
            item.single = cp;
            return item;
        }
        ClassItem item;
        item.isSingle = true;
        item.single = readCodePoint();
        return item;
    }

    std::shared_ptr<Node> parseCharClass() {
        ++pos_; // consume '['
        CharSet set;
        if (peek() == '^') {
            set.negated = true;
            ++pos_;
        }
        bool first = true;
        while (!atEnd() && (peek() != ']' || first)) {
            first = false;
            ClassItem item = parseClassItem();
            if (item.isSingle && peek() == '-' && peek(1) != ']' && peek(1) != '\0') {
                ++pos_; // consume '-'
                ClassItem end = parseClassItem();
                if (!end.isSingle) throw ParseError{};
                const uint32_t lo = std::min(item.single, end.single);
                const uint32_t hi = std::max(item.single, end.single);
                set.ranges.push_back(Range{lo, hi});
            } else if (item.isSingle) {
                set.ranges.push_back(Range{item.single, item.single});
            } else {
                set.ranges.insert(set.ranges.end(), item.ranges.begin(), item.ranges.end());
            }
        }
        if (peek() != ']') throw ParseError{};
        ++pos_; // consume ']'
        if (set.ranges.empty() && !set.negated) throw ParseError{};
        return makeClassNode(std::move(set));
    }
};

struct TextDecoder {
    const char* data;
    size_t size;

    bool next(size_t pos, uint32_t& cp, size_t& nextPos) const {
        if (pos >= size) return false;
        const auto decoded = unicode_word::decodeAt(data, size, pos);
        cp = decoded.valid ? decoded.codePoint : static_cast<uint32_t>(0xFFFD);
        nextPos = pos + (decoded.length == 0 ? 1 : decoded.length);
        if (nextPos > size) nextPos = size;
        return true;
    }

    bool previous(size_t pos, uint32_t& cp, size_t& prevPos) const {
        if (pos == 0) return false;
        if (pos > size) pos = size;
        size_t lead = pos - 1;
        for (int hops = 0; hops < 3 && lead > 0 &&
                            (static_cast<unsigned char>(data[lead]) & 0xC0) == 0x80;
             ++hops) {
            --lead;
        }
        prevPos = lead;
        if (lead < size) {
            const auto decoded = unicode_word::decodeAt(data, size, lead);
            if (decoded.valid && lead + decoded.length == pos) {
                cp = decoded.codePoint;
            } else {
                cp = static_cast<unsigned char>(data[lead]);
            }
        } else {
            cp = static_cast<unsigned char>(data[lead]);
        }
        return true;
    }
};

struct MatchContext {
    const TextDecoder& decoder;
    bool caseInsensitive = false;
    bool multiline = true;
    size_t steps = 0;
    size_t maxSteps = 8000000;
    size_t depth = 0;
    bool exhausted = false;

    static constexpr size_t MAX_DEPTH = 256;

    bool step() {
        if (++steps > maxSteps) {
            exhausted = true;
            return false;
        }
        return true;
    }
};

using Continuation = std::function<bool(size_t)>;

inline bool matchNode(
    const std::shared_ptr<Node>& node,
    size_t pos,
    MatchContext& ctx,
    const Continuation& cont);

inline bool matchSequence(
    const std::vector<std::shared_ptr<Node>>& parts,
    size_t index,
    size_t pos,
    MatchContext& ctx,
    const Continuation& cont) {
    if (index >= parts.size()) return cont(pos);
    return matchNode(parts[index], pos, ctx, [&](size_t nextPos) {
        return matchSequence(parts, index + 1, nextPos, ctx, cont);
    });
}

inline bool consumeSimpleNode(const Node& node, size_t pos, MatchContext& ctx, size_t& nextPos) {
    if (!ctx.step()) return false;
    uint32_t cp = 0;
    size_t after = pos;
    if (!ctx.decoder.next(pos, cp, after)) return false;
    bool ok = false;
    switch (node.kind) {
        case NodeKind::Literal: {
            if (ctx.caseInsensitive) {
                ok = simpleLower(cp) == simpleLower(node.literal) ||
                     simpleUpper(cp) == simpleUpper(node.literal);
            } else {
                ok = cp == node.literal;
            }
            break;
        }
        case NodeKind::Dot:
            ok = cp != '\n' && cp != '\r' && cp != 0x2028 && cp != 0x2029;
            break;
        case NodeKind::CharClass:
            ok = charSetMatches(node.charSet, cp, ctx.caseInsensitive);
            break;
        default:
            break;
    }
    if (!ok) return false;
    nextPos = after;
    return true;
}

enum class DeterministicKind { NoMatch, Match, Ambiguous };

struct DeterministicResult {
    DeterministicKind kind = DeterministicKind::NoMatch;
    size_t nextPos = 0;
};

/**
 * Match nodes whose only possible outcome at a position is a single end
 * offset (consuming atoms, concatenations and same-length alternations).
 * This lets bounded repetitions run iteratively instead of recursing once per
 * repetition and hitting MAX_DEPTH.
 */
inline DeterministicResult matchDeterministically(
    const std::shared_ptr<Node>& node,
    size_t pos,
    MatchContext& ctx) {
    if (!node || ctx.exhausted) return {DeterministicKind::NoMatch, pos};
    switch (node->kind) {
        case NodeKind::Literal:
        case NodeKind::Dot:
        case NodeKind::CharClass: {
            size_t nextPos = pos;
            if (!consumeSimpleNode(*node, pos, ctx, nextPos)) {
                return {DeterministicKind::NoMatch, pos};
            }
            return {DeterministicKind::Match, nextPos};
        }
        case NodeKind::Concat: {
            size_t current = pos;
            for (const auto& child : node->children) {
                DeterministicResult result = matchDeterministically(child, current, ctx);
                if (ctx.exhausted || result.kind != DeterministicKind::Match) return result;
                current = result.nextPos;
            }
            return {DeterministicKind::Match, current};
        }
        case NodeKind::Alternate: {
            bool matched = false;
            size_t matchEnd = pos;
            for (const auto& child : node->children) {
                DeterministicResult result = matchDeterministically(child, pos, ctx);
                if (ctx.exhausted) return {DeterministicKind::NoMatch, pos};
                if (result.kind == DeterministicKind::Ambiguous) {
                    return {DeterministicKind::Ambiguous, pos};
                }
                if (result.kind != DeterministicKind::Match) continue;
                if (!matched) {
                    matched = true;
                    matchEnd = result.nextPos;
                } else if (matchEnd != result.nextPos) {
                    return {DeterministicKind::Ambiguous, pos};
                }
            }
            return matched ? DeterministicResult{DeterministicKind::Match, matchEnd}
                           : DeterministicResult{DeterministicKind::NoMatch, pos};
        }
        default:
            return {DeterministicKind::Ambiguous, pos};
    }
}

inline bool matchRepeatGeneric(
    const std::shared_ptr<Node>& child,
    size_t pos,
    size_t count,
    size_t minRepeat,
    size_t maxRepeat,
    bool greedy,
    MatchContext& ctx,
    const Continuation& cont) {
    if (ctx.depth >= MatchContext::MAX_DEPTH) return false;
    if (!ctx.step()) return false;

    if (count < maxRepeat) {
        auto consume = [&]() -> bool {
            ++ctx.depth;
            const bool result = matchNode(child, pos, ctx, [&](size_t nextPos) {
                if (nextPos == pos && count >= minRepeat) return false;
                return matchRepeatGeneric(
                    child, nextPos, count + 1, minRepeat, maxRepeat, greedy, ctx, cont);
            });
            --ctx.depth;
            return result;
        };
        auto exit = [&]() -> bool {
            if (count < minRepeat) return false;
            if (!ctx.step()) return false;
            return cont(pos);
        };
        if (greedy) {
            if (consume()) return true;
            if (ctx.exhausted) return false;
            return exit();
        }
        if (exit()) return true;
        if (ctx.exhausted) return false;
        return consume();
    }
    if (count < minRepeat) return false;
    return cont(pos);
}

inline bool matchRepeat(
    const Node& node,
    size_t pos,
    MatchContext& ctx,
    const Continuation& cont) {
    const std::shared_ptr<Node>& child = node.children.front();
    const size_t minRepeat = node.minRepeat;
    const size_t maxRepeat = node.maxRepeat;

    if (child &&
        (child->kind == NodeKind::Literal || child->kind == NodeKind::Dot ||
         child->kind == NodeKind::CharClass || child->kind == NodeKind::Concat ||
         child->kind == NodeKind::Alternate)) {
        std::vector<size_t> positions;
        positions.push_back(pos);
        size_t current = pos;
        size_t count = 0;
        bool ambiguous = false;
        while (count < maxRepeat) {
            DeterministicResult result = matchDeterministically(child, current, ctx);
            if (ctx.exhausted) return false;
            if (result.kind == DeterministicKind::Ambiguous) {
                ambiguous = true;
                break;
            }
            if (result.kind == DeterministicKind::NoMatch) break;
            if (result.nextPos == current) {
                ambiguous = true;
                break;
            }
            current = result.nextPos;
            positions.push_back(current);
            ++count;
        }
        if (ambiguous) {
            return matchRepeatGeneric(
                child, pos, 0, minRepeat, maxRepeat, node.greedy, ctx, cont);
        }
        if (count < minRepeat) return false;
        if (node.greedy) {
            for (size_t k = count + 1; k-- > minRepeat;) {
                if (!ctx.step()) return false;
                if (cont(positions[k])) return true;
                if (ctx.exhausted) return false;
            }
        } else {
            for (size_t k = minRepeat; k <= count; ++k) {
                if (!ctx.step()) return false;
                if (cont(positions[k])) return true;
                if (ctx.exhausted) return false;
            }
        }
        return false;
    }

    return matchRepeatGeneric(
        child, pos, 0, minRepeat, maxRepeat, node.greedy, ctx, cont);
}

inline bool matchNode(
    const std::shared_ptr<Node>& node,
    size_t pos,
    MatchContext& ctx,
    const Continuation& cont) {
    if (!node || ctx.exhausted) return false;
    if (!ctx.step()) return false;

    switch (node->kind) {
        case NodeKind::Empty:
            return cont(pos);
        case NodeKind::Literal: {
            uint32_t cp = 0;
            size_t after = pos;
            if (!ctx.decoder.next(pos, cp, after)) return false;
            const bool matches = ctx.caseInsensitive
                ? (simpleLower(cp) == simpleLower(node->literal) ||
                   simpleUpper(cp) == simpleUpper(node->literal))
                : cp == node->literal;
            return matches && cont(after);
        }
        case NodeKind::Dot: {
            uint32_t cp = 0;
            size_t after = pos;
            if (!ctx.decoder.next(pos, cp, after)) return false;
            if (cp == '\n' || cp == '\r' || cp == 0x2028 || cp == 0x2029) return false;
            return cont(after);
        }
        case NodeKind::CharClass: {
            uint32_t cp = 0;
            size_t after = pos;
            if (!ctx.decoder.next(pos, cp, after)) return false;
            if (!charSetMatches(node->charSet, cp, ctx.caseInsensitive)) return false;
            return cont(after);
        }
        case NodeKind::AnchorStart: {
            const bool atStart = pos == 0 ||
                (ctx.multiline && pos <= ctx.decoder.size && ctx.decoder.data[pos - 1] == '\n');
            return atStart && cont(pos);
        }
        case NodeKind::AnchorEnd: {
            bool atEnd = pos >= ctx.decoder.size;
            if (!atEnd && ctx.multiline) {
                const char next = ctx.decoder.data[pos];
                atEnd = next == '\n' || next == '\r';
            }
            return atEnd && cont(pos);
        }
        case NodeKind::WordBoundary:
        case NodeKind::NonWordBoundary: {
            uint32_t prevCp = 0;
            size_t prevPos = 0;
            uint32_t nextCp = 0;
            size_t nextPos = pos;
            const bool hasPrev = ctx.decoder.previous(pos, prevCp, prevPos);
            const bool hasNext = ctx.decoder.next(pos, nextCp, nextPos);
            const bool prevWord = hasPrev && unicode_word::isWordCodePoint(prevCp);
            const bool nextWord = hasNext && unicode_word::isWordCodePoint(nextCp);
            const bool boundary = prevWord != nextWord;
            const bool ok = node->kind == NodeKind::WordBoundary ? boundary : !boundary;
            return ok && cont(pos);
        }
        case NodeKind::Concat:
            return matchSequence(node->children, 0, pos, ctx, cont);
        case NodeKind::Alternate: {
            for (const auto& child : node->children) {
                if (matchNode(child, pos, ctx, cont)) return true;
                if (ctx.exhausted) return false;
            }
            return false;
        }
        case NodeKind::Repeat:
            return matchRepeat(*node, pos, ctx, cont);
    }
    return false;
}

} // namespace detail

/**
 * Find non-overlapping regex matches using a bounded backtracking matcher.
 *
 * Supported subset: literals, ., character classes (including shorthand
 * escapes), anchors ^/$ (multiline), \b/\B, grouping, alternation and greedy
 * or lazy quantifiers (* + ? {m,n}). Lookaround and backreferences are
 * intentionally rejected. A deterministic step budget and input-size cap
 * prevent catastrophic backtracking from blocking the editor.
 */
inline std::vector<Match> findMatches(
    const std::string& pattern,
    const std::string& content,
    bool caseInsensitive,
    size_t cap,
    size_t maxSteps = 8000000) {
    std::vector<Match> matches;
    if (pattern.empty() || cap == 0) return matches;
    constexpr size_t MAX_REGEX_INPUT_BYTES = 4 * 1024 * 1024;
    if (content.size() > MAX_REGEX_INPUT_BYTES) return matches;

    std::shared_ptr<detail::Node> root;
    try {
        detail::Parser parser(pattern);
        root = parser.parse();
    } catch (...) {
        return matches;
    }
    if (!root) return matches;

    detail::TextDecoder decoder{content.data(), content.size()};
    detail::MatchContext ctx{decoder, caseInsensitive, true, 0, maxSteps, 0, false};

    size_t start = 0;
    while (start <= content.size() && matches.size() < cap && !ctx.exhausted) {
        size_t matchEnd = std::numeric_limits<size_t>::max();
        ctx.depth = 0;
        const bool matched = detail::matchNode(root, start, ctx, [&](size_t end) {
            matchEnd = end;
            return true;
        });
        if (matched && matchEnd != std::numeric_limits<size_t>::max()) {
            matches.push_back(Match{start, matchEnd});
            if (matchEnd > start) {
                start = matchEnd;
                continue;
            }
            if (start >= content.size()) break;
        }

        size_t nextStart = start;
        uint32_t cp = 0;
        if (!decoder.next(start, cp, nextStart) || nextStart <= start) break;
        start = nextStart;
    }
    return matches;
}

} // namespace margelo::nitro::editorengine::safe_regex

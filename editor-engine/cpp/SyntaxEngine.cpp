#include "SyntaxEngine.hpp"
#include "HybridEditorEngine.hpp"
#include <iostream>
#include <cstring>
#include <algorithm>
#include <vector>

namespace margelo::nitro::editorengine {

static int getCapturePriority(const std::string& type) {
    if (type == "keyword") return 6;
    if (type == "function") return 5;
    if (type == "property") return 4;
    if (type == "string") return 3;
    if (type == "number") return 2;
    if (type == "comment") return 1;
    return 0; // variable / default
}

SyntaxEngine::SyntaxEngine(const PieceTable* pieceTable) : pieceTable_(pieceTable) {
    parser_ = ts_parser_new();
    ts_parser_set_language(parser_, tree_sitter_javascript());
    ts_parser_set_timeout_micros(parser_, PARSE_TIMEOUT_MICROS);
    tree_ = nullptr;
    query_ = nullptr;

    const char* query_source = R"(
        (identifier) @variable
        (string) @string
        (number) @number
        (comment) @comment
        (property_identifier) @property
        (function_declaration name: (identifier) @function)
        (call_expression function: (identifier) @function)

        "import" @keyword
        "export" @keyword
        "from" @keyword
        "class" @keyword
        "function" @keyword
        "const" @keyword
        "let" @keyword
        "var" @keyword
        "if" @keyword
        "else" @keyword
        "for" @keyword
        "while" @keyword
        "do" @keyword
        "switch" @keyword
        "case" @keyword
        "return" @keyword
        "break" @keyword
        "continue" @keyword
        "yield" @keyword
        "await" @keyword
        "async" @keyword
        "try" @keyword
        "catch" @keyword
        "finally" @keyword
        "throw" @keyword
        "new" @keyword
        "delete" @keyword
        "typeof" @keyword
        "instanceof" @keyword
        "in" @keyword
        "of" @keyword
        "extends" @keyword
        "static" @keyword
        "get" @keyword
        "set" @keyword
        "default" @keyword
        "void" @keyword
        "with" @keyword
        "debugger" @keyword
        (this) @keyword
        (super) @keyword
        (true) @keyword
        (false) @keyword
        (null) @keyword
    )";
    uint32_t error_offset;
    TSQueryError error_type;
    query_ = ts_query_new(tree_sitter_javascript(), query_source, strlen(query_source), &error_offset, &error_type);

    if (!query_) {
        internalErrors_.push_back("TSQuery failed to compile. Error type: " + std::to_string(error_type) + " at offset: " + std::to_string(error_offset));
        const char* safe_query = R"(
            (identifier) @variable
            (string) @string
            (number) @number
            (comment) @comment
        )";
        query_ = ts_query_new(tree_sitter_javascript(), safe_query, strlen(safe_query), &error_offset, &error_type);
        if (!query_) {
            internalErrors_.push_back("Safe TSQuery also failed. Error type: " + std::to_string(error_type));
        }
    }

    if (query_) {
        uint32_t count = ts_query_capture_count(query_);
        captureNames_.resize(count);
        capturePriorities_.resize(count);
        for (uint32_t i = 0; i < count; ++i) {
            uint32_t len = 0;
            const char* name = ts_query_capture_name_for_id(query_, i, &len);
            captureNames_[i] = std::string(name, len);
            capturePriorities_[i] = getCapturePriority(captureNames_[i]);
        }
    }
}

SyntaxEngine::~SyntaxEngine() {
    if (query_) ts_query_delete(query_);
    if (tree_) ts_tree_delete(tree_);
    if (parser_) ts_parser_delete(parser_);
}

const char* SyntaxEngine::readCallback(void* payload, uint32_t byte_index, TSPoint /* position */, uint32_t* bytes_read) {
    const SyntaxEngine* engine = static_cast<const SyntaxEngine*>(payload);
    if (!engine || !engine->pieceTable_) {
        *bytes_read = 0;
        return "";
    }

    auto chunk = engine->pieceTable_->getChunkAtOffset(byte_index);
    if (!chunk.first) {
        *bytes_read = 0;
        return "";
    }

    *bytes_read = chunk.second;
    return chunk.first;
}

void SyntaxEngine::parseFull() {
    if (tree_) {
        ts_tree_delete(tree_);
        tree_ = nullptr;
    }
    hasDirtyTree_ = false;

    if (!pieceTable_ || pieceTable_->length() > MAX_PARSE_BYTES) {
        syntaxDisabledForLargeDoc_ = true;
        return;
    }
    syntaxDisabledForLargeDoc_ = false;

    ts_parser_reset(parser_);
    TSInput input;
    input.payload = this;
    input.read = readCallback;
    input.encoding = TSInputEncodingUTF8;

    tree_ = ts_parser_parse(parser_, nullptr, input);
    if (!tree_) {
        // Timed out on complex/minified input; disable until next loadContent
        syntaxDisabledForLargeDoc_ = true;
    }
}

void SyntaxEngine::markDirtyEdit(
    size_t startByte,
    size_t oldEndByte,
    size_t newEndByte,
    TSPoint startPoint,
    TSPoint oldEndPoint,
    TSPoint newEndPoint
) {
    applyEditOnly(startByte, oldEndByte, newEndByte, startPoint, oldEndPoint, newEndPoint);
}

void SyntaxEngine::applyEditOnly(
    size_t startByte,
    size_t oldEndByte,
    size_t newEndByte,
    TSPoint startPoint,
    TSPoint oldEndPoint,
    TSPoint newEndPoint
) {
    if (!pieceTable_) return;
    if (pieceTable_->length() > MAX_PARSE_BYTES) {
        if (tree_) {
            ts_tree_delete(tree_);
            tree_ = nullptr;
        }
        syntaxDisabledForLargeDoc_ = true;
        hasDirtyTree_ = false;
        return;
    }
    if (syntaxDisabledForLargeDoc_ || !tree_) return;

    TSInputEdit edit;
    edit.start_byte = static_cast<uint32_t>(startByte);
    edit.old_end_byte = static_cast<uint32_t>(oldEndByte);
    edit.new_end_byte = static_cast<uint32_t>(newEndByte);
    edit.start_point = startPoint;
    edit.old_end_point = oldEndPoint;
    edit.new_end_point = newEndPoint;

    ts_tree_edit(tree_, &edit);
    hasDirtyTree_ = true;
}

void SyntaxEngine::reparseEditedTree() {
    if (!hasDirtyTree_) return;
    hasDirtyTree_ = false;

    if (!pieceTable_ || pieceTable_->length() > MAX_PARSE_BYTES) {
        if (tree_) {
            ts_tree_delete(tree_);
            tree_ = nullptr;
        }
        syntaxDisabledForLargeDoc_ = true;
        return;
    }
    if (syntaxDisabledForLargeDoc_) return;

    if (!tree_) {
        parseFull();
        return;
    }

    TSInput input;
    input.payload = this;
    input.read = readCallback;
    input.encoding = TSInputEncodingUTF8;

    TSTree* new_tree = ts_parser_parse(parser_, tree_, input);
    if (new_tree) {
        ts_tree_delete(tree_);
        tree_ = new_tree;
    } else {
        // Parse timed out; release stale tree to avoid corrupt incremental edits
        ts_tree_delete(tree_);
        tree_ = nullptr;
        syntaxDisabledForLargeDoc_ = true;
        ts_parser_reset(parser_);
    }
}

void SyntaxEngine::applyEditAndParse(
    size_t startByte,
    size_t oldEndByte,
    size_t newEndByte,
    TSPoint startPoint,
    TSPoint oldEndPoint,
    TSPoint newEndPoint
) {
    if (syntaxDisabledForLargeDoc_) return;
    if (!tree_) {
        parseFull();
        return;
    }
    applyEditOnly(startByte, oldEndByte, newEndByte, startPoint, oldEndPoint, newEndPoint);
    reparseEditedTree();
}

std::vector<SyntaxToken> SyntaxEngine::getSyntaxTokens(int startLine, int endLine) {
    std::vector<SyntaxToken> tokens;
    if (syntaxDisabledForLargeDoc_ || !pieceTable_ || !query_) return tokens;
    if (hasDirtyTree_) {
        reparseEditedTree();
    }
    if (!tree_) return tokens;

    uint32_t minRow = static_cast<uint32_t>(std::max(0, startLine - 1));
    uint32_t maxRow = static_cast<uint32_t>(std::max(0, endLine - 1));
    if (maxRow < minRow) return tokens;

    // Pre-check visible rows: skip oversized lines to keep frame times constant
    const uint32_t rowSpan = maxRow - minRow + 1;
    struct RowInfo {
        bool initialized = false;
        bool oversized = false;
        bool ascii = true;
        std::string text;
        std::vector<uint32_t> map;
        double u16len = 0;
        double toCol(uint32_t byteOff) const {
            if (ascii) return static_cast<double>(std::min<size_t>(byteOff, text.size()));
            return static_cast<double>(map[std::min<size_t>(byteOff, text.size())]);
        }
    };
    std::vector<RowInfo> rows(rowSpan);

    bool anyHighlightableRow = false;
    for (uint32_t i = 0; i < rowSpan; ++i) {
        auto [bStart, bEnd] = pieceTable_->getLineByteBounds(minRow + i);
        if (bEnd > bStart && (bEnd - bStart) > MAX_TOKENIZE_LINE_BYTES) {
            rows[i].initialized = true;
            rows[i].oversized = true;
        } else {
            anyHighlightableRow = true;
        }
    }
    if (!anyHighlightableRow) return tokens;

    auto rowInfo = [&](uint32_t r) -> RowInfo& {
        RowInfo& ri = rows[r - minRow];
        if (ri.initialized) return ri;
        ri.initialized = true;
        ri.text = pieceTable_->getLine(r);
        for (unsigned char c : ri.text) {
            if (c >= 0x80) {
                ri.ascii = false;
                break;
            }
        }
        if (ri.ascii) {
            ri.u16len = static_cast<double>(ri.text.size());
        } else {
            ri.map.assign(ri.text.size() + 1, 0);
            uint32_t col = 0;
            size_t i = 0;
            const size_t n = ri.text.size();
            while (i < n) {
                unsigned char c = static_cast<unsigned char>(ri.text[i]);
                size_t step = c < 0x80 ? 1 : (c & 0xE0) == 0xC0 ? 2 : (c & 0xF0) == 0xE0 ? 3 : (c & 0xF8) == 0xF0 ? 4 : 1;
                uint32_t units = (step == 4) ? 2 : 1;
                for (size_t k = 0; k < step && i + k <= n; ++k) ri.map[i + k] = col;
                i += step;
                col += units;
                if (i > n) i = n;
            }
            ri.map[n] = col;
            ri.u16len = static_cast<double>(col);
        }
        return ri;
    };

    TSNode root_node = ts_tree_root_node(tree_);
    TSQueryCursor* cursor = ts_query_cursor_new();
    ts_query_cursor_set_match_limit(cursor, 2048);

    TSPoint start_point = {minRow, 0};
    TSPoint end_point = {maxRow + 1, 0};
    ts_query_cursor_set_point_range(cursor, start_point, end_point);
    ts_query_cursor_exec(cursor, query_, root_node);

    struct RawToken {
        double line;
        double startCol;
        double endCol;
        uint32_t captureId;
        int priority;
    };
    std::vector<RawToken> rawTokens;

    TSQueryMatch match;
    while (ts_query_cursor_next_match(cursor, &match)) {
        for (uint16_t i = 0; i < match.capture_count; ++i) {
            const TSQueryCapture& capture = match.captures[i];
            TSNode node = capture.node;

            TSPoint start = ts_node_start_point(node);
            TSPoint end = ts_node_end_point(node);

            uint32_t capIdx = capture.index;
            int priority = (capIdx < capturePriorities_.size()) ? capturePriorities_[capIdx] : 0;

            uint32_t rStart = std::max(start.row, minRow);
            uint32_t rEnd = std::min(end.row, maxRow);

            for (uint32_t r = rStart; r <= rEnd; ++r) {
                RowInfo& ri = rowInfo(r);
                if (ri.oversized) continue;
                double sCol = (r == start.row) ? ri.toCol(start.column) : 0.0;
                double eCol = (r == end.row) ? ri.toCol(end.column) : ri.u16len;

                if (eCol > sCol) {
                    rawTokens.push_back(RawToken{
                        static_cast<double>(r + 1),
                        sCol,
                        eCol,
                        capIdx,
                        priority
                    });
                }
            }
        }
    }

    ts_query_cursor_delete(cursor);

    std::stable_sort(rawTokens.begin(), rawTokens.end(), [](const RawToken& a, const RawToken& b) {
        if (a.line != b.line) return a.line < b.line;
        if (a.startCol != b.startCol) return a.startCol < b.startCol;
        if (a.priority != b.priority) return a.priority > b.priority;
        return (a.endCol - a.startCol) > (b.endCol - b.startCol);
    });

    tokens.reserve(rawTokens.size());
    double currentLine = -1;
    double lastEndCol = -1;

    for (const auto& rt : rawTokens) {
        if (rt.line != currentLine) {
            currentLine = rt.line;
            lastEndCol = -1;
        }
        if (rt.startCol >= lastEndCol) {
            const std::string& typeStr = (rt.captureId < captureNames_.size()) ? captureNames_[rt.captureId] : "variable";
            tokens.push_back(SyntaxToken(rt.line, rt.startCol, rt.endCol, typeStr));
            lastEndCol = rt.endCol;
        }
    }

    return tokens;
}

} // namespace margelo::nitro::editorengine

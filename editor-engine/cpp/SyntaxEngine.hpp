#pragma once

#include <string>
#include <vector>
#include <tree_sitter/api.h>
#include "HybridEditorEngineSpec.hpp"

extern "C" TSLanguage *tree_sitter_javascript();

namespace margelo::nitro::editorengine {

class PieceTable;

class SyntaxEngine {
public:
    static constexpr size_t MAX_PARSE_BYTES = 2 * 1024 * 1024;       // 2 MB
    static constexpr size_t MAX_TOKENIZE_LINE_BYTES = 16 * 1024;     // 16 KB per line
    static constexpr uint64_t PARSE_TIMEOUT_MICROS = 250000;         // 250 ms budget for large/initial parses

    explicit SyntaxEngine(const PieceTable* pieceTable);
    ~SyntaxEngine();

    void parseFull();

    void applyEditOnly(
        size_t startByte,
        size_t oldEndByte,
        size_t newEndByte,
        TSPoint startPoint,
        TSPoint oldEndPoint,
        TSPoint newEndPoint
    );

    void reparseEditedTree();

    void markDirtyEdit(
        size_t startByte,
        size_t oldEndByte,
        size_t newEndByte,
        TSPoint startPoint,
        TSPoint oldEndPoint,
        TSPoint newEndPoint
    );

    void applyEditAndParse(
        size_t startByte,
        size_t oldEndByte,
        size_t newEndByte,
        TSPoint startPoint,
        TSPoint oldEndPoint,
        TSPoint newEndPoint
    );

    std::vector<SyntaxToken> getSyntaxTokens(int startLine, int endLine);
    const std::vector<std::string>& getInternalErrors() const { return internalErrors_; }

private:
    const PieceTable* pieceTable_;
    TSParser* parser_;
    TSTree* tree_;
    TSQuery* query_;
    bool hasDirtyTree_ = false;
    bool syntaxDisabledForLargeDoc_ = false;
    std::vector<std::string> captureNames_;
    std::vector<int> capturePriorities_;
    std::vector<std::string> internalErrors_;

    std::vector<SyntaxToken> tokenizeViewportFallback(int startLine, int endLine);
    static const char* readCallback(void* payload, uint32_t byte_index, TSPoint position, uint32_t* bytes_read);
};

} // namespace margelo::nitro::editorengine

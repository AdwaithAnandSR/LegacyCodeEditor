#pragma once

#include <string>
#include <vector>
#include <deque>
#include <thread>
#include <mutex>
#include <condition_variable>
#include <cstdint>
#include <tree_sitter/api.h>
#include "HybridEditorEngineSpec.hpp"

extern "C" TSLanguage *tree_sitter_javascript();
extern "C" TSLanguage *tree_sitter_json();

namespace margelo::nitro::editorengine {

class PieceTable;

class SyntaxEngine {
public:
    static constexpr size_t MAX_PARSE_BYTES = 2 * 1024 * 1024;       // 2 MB
    static constexpr size_t MAX_TOKENIZE_LINE_BYTES = 16 * 1024;     // 16 KB per line
    static constexpr size_t SYNC_FULL_PARSE_BYTES = 64 * 1024;       // 64 KB sync threshold
    static constexpr uint64_t PARSE_TIMEOUT_MICROS = 8000;           // 8 ms JS-thread frame budget

    explicit SyntaxEngine(const PieceTable* pieceTable, SyntaxLanguage language = SyntaxLanguage::JAVASCRIPT);
    ~SyntaxEngine();

    void setLanguage(SyntaxLanguage language);
    SyntaxLanguage getLanguage() const { return language_; }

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
    int getSyntaxStatus();
    const std::vector<std::string>& getInternalErrors() const { return internalErrors_; }

private:
    const PieceTable* pieceTable_;
    SyntaxLanguage language_;
    TSParser* parser_;
    TSTree* tree_;
    TSQuery* query_;
    bool hasDirtyTree_ = false;
    bool syntaxDisabledForLargeDoc_ = false;
    std::vector<std::string> captureNames_;
    std::vector<int> capturePriorities_;
    std::vector<std::string> internalErrors_;

    // Background worker state (tree_ & parser_ stay strictly JS-thread owned)
    struct GenEdit {
        uint64_t gen;
        TSInputEdit edit;
    };
    uint64_t currentGen_ = 0;
    uint64_t lastEnqueuedGen_ = 0;
    bool bgCatchupPending_ = false;
    std::deque<GenEdit> pendingEdits_;
    bool pendingEditsOverflow_ = false;

    // Viewport token cache (JS-thread only; invalidated whenever tree/gen changes)
    bool cachedTokensValid_ = false;
    uint32_t cachedMinRow_ = 0;
    uint32_t cachedMaxRow_ = 0;
    std::vector<SyntaxToken> cachedTokens_;

    std::thread bgThread_;
    std::mutex bgMutex_;
    std::condition_variable bgCv_;
    bool stopWorker_ = false;
    bool hasJob_ = false;
    bool workerBusy_ = false;
    uint64_t jobGen_ = 0;
    std::string jobSnapshot_;
    TSTree* completedTree_ = nullptr;
    uint64_t completedGen_ = 0;
    SyntaxLanguage jobLanguage_ = SyntaxLanguage::JAVASCRIPT;

    void initializeLanguage();
    void workerLoop();
    void enqueueBackgroundParse();
    void adoptCompletedTree();
    std::vector<SyntaxToken> tokenizeViewportFallback(int startLine, int endLine);
    static const char* readCallback(void* payload, uint32_t byte_index, TSPoint position, uint32_t* bytes_read);
};

} // namespace margelo::nitro::editorengine

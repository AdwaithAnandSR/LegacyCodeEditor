#pragma once

#include <atomic>
#include <cstdint>
#include <deque>
#include <memory>
#include <mutex>
#include <condition_variable>
#include <string>
#include <thread>
#include <vector>
#include <tree_sitter/api.h>
#include "HybridEditorEngineSpec.hpp"

extern "C" TSLanguage *tree_sitter_javascript();
extern "C" TSLanguage *tree_sitter_json();

namespace margelo::nitro::editorengine {

class PieceTable;

// Document snapshot flattened and indexed on the background syntax worker.
// The JS thread only swaps the resulting shared buffer/indices into PieceTable.
struct CompactSnapshot {
    std::shared_ptr<std::string> content;
    std::vector<uint32_t> lineStarts;
    uint32_t utf16Length = 0;
    uint32_t lfCount = 0;
    uint64_t revision = 0;
};

class SyntaxEngine {
public:
    static constexpr size_t MAX_PARSE_BYTES = 2 * 1024 * 1024;       // 2 MB
    static constexpr size_t MAX_TOKENIZE_LINE_BYTES = 16 * 1024;     // 16 KB per line

    explicit SyntaxEngine(const PieceTable* pieceTable, SyntaxLanguage language = SyntaxLanguage::JAVASCRIPT);
    ~SyntaxEngine();

    void setLanguage(SyntaxLanguage language);
    SyntaxLanguage getLanguage() const { return language_; }

    // Queue a new document snapshot for background parsing. The snapshot is
    // shared with PieceTable, so no full-document copy happens on the JS thread.
    void loadDocument(std::shared_ptr<const std::string> content);
    void parseFull();

    void applyEditOnly(
        size_t startByte,
        size_t oldEndByte,
        size_t newEndByte,
        TSPoint startPoint,
        TSPoint oldEndPoint,
        TSPoint newEndPoint,
        const std::string& insertedText
    );

    void reparseEditedTree();

    void markDirtyEdit(
        size_t startByte,
        size_t oldEndByte,
        size_t newEndByte,
        TSPoint startPoint,
        TSPoint oldEndPoint,
        TSPoint newEndPoint,
        const std::string& insertedText
    );

    void applyEditAndParse(
        size_t startByte,
        size_t oldEndByte,
        size_t newEndByte,
        TSPoint startPoint,
        TSPoint oldEndPoint,
        TSPoint newEndPoint,
        const std::string& insertedText
    );

    std::vector<SyntaxToken> getSyntaxTokens(int startLine, int endLine);
    int getSyntaxStatus();
    const std::vector<std::string>& getInternalErrors() const { return internalErrors_; }

    uint64_t getDocumentRevision() const { return documentRevision_; }
    bool hasCompletedCompaction() const {
        return compactResultReady_.load(std::memory_order_acquire);
    }
    std::shared_ptr<CompactSnapshot> takeCompletedCompaction();
    void requestCompaction();

private:
    const PieceTable* pieceTable_;
    SyntaxLanguage language_;
    TSTree* tree_;
    TSQuery* query_;
    bool hasDirtyTree_ = false;
    bool syntaxDisabledForLargeDoc_ = false;
    std::vector<std::string> captureNames_;
    std::vector<int> capturePriorities_;
    std::vector<std::string> internalErrors_;

    // Background worker state (tree_ and query_ stay strictly JS-thread owned)
    struct GenEdit {
        uint64_t gen;
        TSInputEdit edit;
    };
    struct DocOp {
        enum class Type { LOAD, REPLACE };
        Type type;
        uint64_t revision;
        size_t startByte = 0;
        size_t oldEndByte = 0;
        std::shared_ptr<const std::string> loadSnapshot;
        std::string insertedText;
    };
    uint64_t currentGen_ = 0;
    uint64_t lastEnqueuedGen_ = 0;
    uint64_t documentRevision_ = 0;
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
    bool jobParse_ = false;
    bool workerBusy_ = false;
    uint64_t jobGen_ = 0;
    uint64_t latestGen_ = 0;
    TSTree* completedTree_ = nullptr;
    uint64_t completedGen_ = 0;
    SyntaxLanguage jobLanguage_ = SyntaxLanguage::JAVASCRIPT;

    // Edits are applied to the worker-owned document snapshot off the JS thread.
    std::deque<DocOp> pendingDocOps_;
    std::shared_ptr<const std::string> workerSnapshot_;
    std::string workerEditable_;
    bool workerSnapshotMutable_ = false;
    uint64_t workerSnapshotRevision_ = 0;

    bool compactQueued_ = false;
    bool compactInFlight_ = false;
    std::shared_ptr<CompactSnapshot> completedCompact_;
    std::atomic<bool> compactResultReady_{false};

    void initializeLanguage();
    void workerLoop();
    void enqueueBackgroundParse();
    void recordDocumentEdit(size_t startByte, size_t oldEndByte, const std::string& insertedText);
    void applyDocOp(const DocOp& op);
    void adoptCompletedTree();
    std::vector<SyntaxToken> tokenizeViewportFallback(int startLine, int endLine);
};

} // namespace margelo::nitro::editorengine

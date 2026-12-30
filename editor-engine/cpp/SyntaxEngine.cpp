#include "SyntaxEngine.hpp"
#include "HybridEditorEngine.hpp"
#include <iostream>
#include <cstring>
#include <algorithm>
#include <vector>
#include <unordered_set>
#include <cctype>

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

static const TSLanguage* grammarForLanguage(SyntaxLanguage language) {
    switch (language) {
        case SyntaxLanguage::JSON:
            return tree_sitter_json();
        case SyntaxLanguage::TYPESCRIPT:
            // TypeScript currently shares the JavaScript grammar; TS-only
            // syntax falls through to error nodes / fallback tokens.
        case SyntaxLanguage::JAVASCRIPT:
        default:
            return tree_sitter_javascript();
    }
}

static const char* queryForLanguage(SyntaxLanguage language) {
    static const char* kJavaScriptQuery = R"(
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
    static const char* kJsonQuery = R"(
        (pair key: (_) @property)
        (string) @string
        (number) @number
        [(null) (true) (false)] @keyword
        (comment) @comment
    )";
    return language == SyntaxLanguage::JSON ? kJsonQuery : kJavaScriptQuery;
}

static const char* safeQueryForLanguage(SyntaxLanguage language) {
    static const char* kJavaScriptSafeQuery = R"(
        (identifier) @variable
        (string) @string
        (number) @number
        (comment) @comment
    )";
    static const char* kJsonSafeQuery = R"(
        (pair key: (_) @property)
        (string) @string
        (number) @number
    )";
    return language == SyntaxLanguage::JSON ? kJsonSafeQuery : kJavaScriptSafeQuery;
}

static const std::unordered_set<std::string>& fallbackKeywordsForLanguage(SyntaxLanguage language) {
    static const std::unordered_set<std::string> kJavaScriptKeywords = {
        "import", "export", "from", "class", "function", "const", "let", "var",
        "if", "else", "for", "while", "do", "switch", "case", "return", "break",
        "continue", "yield", "await", "async", "try", "catch", "finally", "throw",
        "new", "delete", "typeof", "instanceof", "in", "of", "extends", "static",
        "get", "set", "default", "void", "with", "debugger", "this", "super",
        "true", "false", "null", "undefined"
    };
    static const std::unordered_set<std::string> kTypeScriptKeywords = [] {
        std::unordered_set<std::string> words = kJavaScriptKeywords;
        const char* extra[] = {
            "type", "interface", "enum", "implements", "public", "private",
            "protected", "readonly", "abstract", "declare", "namespace", "module",
            "as", "is", "keyof", "infer", "never", "unknown", "any", "string",
            "number", "boolean", "symbol", "bigint", "object", "satisfies", "override",
            "accessor", "using"
        };
        for (const char* word : extra) words.insert(word);
        return words;
    }();
    static const std::unordered_set<std::string> kJsonKeywords = {
        "true", "false", "null"
    };
    switch (language) {
        case SyntaxLanguage::JSON:
            return kJsonKeywords;
        case SyntaxLanguage::TYPESCRIPT:
            return kTypeScriptKeywords;
        case SyntaxLanguage::JAVASCRIPT:
        default:
            return kJavaScriptKeywords;
    }
}

void SyntaxEngine::initializeLanguage() {
    const TSLanguage* grammar = grammarForLanguage(language_);
    if (!grammar) {
        internalErrors_.push_back("Failed to resolve Tree-sitter language for syntax engine.");
        return;
    }

    if (query_) {
        ts_query_delete(query_);
        query_ = nullptr;
    }
    captureNames_.clear();
    capturePriorities_.clear();

    uint32_t error_offset = 0;
    TSQueryError error_type = TSQueryErrorNone;
    const char* query_source = queryForLanguage(language_);
    query_ = ts_query_new(grammar, query_source, strlen(query_source), &error_offset, &error_type);
    if (!query_) {
        internalErrors_.push_back("TSQuery failed to compile. Error type: " +
            std::to_string(error_type) + " at offset: " + std::to_string(error_offset));
        const char* safe_query = safeQueryForLanguage(language_);
        query_ = ts_query_new(grammar, safe_query, strlen(safe_query), &error_offset, &error_type);
        if (!query_) {
            internalErrors_.push_back("Safe TSQuery also failed. Error type: " +
                std::to_string(error_type));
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

SyntaxEngine::SyntaxEngine(const PieceTable* pieceTable, SyntaxLanguage language)
    : pieceTable_(pieceTable), language_(language), tree_(nullptr), query_(nullptr) {
    initializeLanguage();
    bgThread_ = std::thread(&SyntaxEngine::workerLoop, this);
}

void SyntaxEngine::setLanguage(SyntaxLanguage language) {
    if (language_ == language) return;
    language_ = language;
    initializeLanguage();
    parseFull();
}

SyntaxEngine::~SyntaxEngine() {
    {
        std::lock_guard<std::mutex> lock(bgMutex_);
        stopWorker_ = true;
        hasJob_ = false;
    }
    bgCv_.notify_one();
    if (bgThread_.joinable()) {
        bgThread_.join();
    }
    if (completedTree_) ts_tree_delete(completedTree_);
    if (query_) ts_query_delete(query_);
    if (tree_) ts_tree_delete(tree_);
}

static std::shared_ptr<CompactSnapshot> buildCompactSnapshot(
    const std::string& text,
    uint64_t revision
) {
    auto snapshot = std::make_shared<CompactSnapshot>();
    snapshot->content = std::make_shared<std::string>(text);
    snapshot->revision = revision;
    const std::string& buf = *snapshot->content;
    snapshot->lineStarts.reserve(64);
    snapshot->lineStarts.push_back(0);
    size_t pos = 0;
    while (pos < buf.size()) {
        const void* nl = std::memchr(buf.data() + pos, '\n', buf.size() - pos);
        if (!nl) break;
        size_t idx = static_cast<const char*>(nl) - buf.data();
        snapshot->lineStarts.push_back(static_cast<uint32_t>(idx + 1));
        pos = idx + 1;
    }
    snapshot->lfCount = static_cast<uint32_t>(snapshot->lineStarts.size() - 1);
    snapshot->utf16Length = static_cast<uint32_t>(utf8_util::utf16Length(buf));
    return snapshot;
}

void SyntaxEngine::applyDocOp(const DocOp& op) {
    if (op.type == DocOp::Type::LOAD) {
        workerSnapshot_ = op.loadSnapshot;
        workerSnapshotMutable_ = false;
        if (workerEditable_.capacity() > 262144) {
            std::string().swap(workerEditable_);
        } else {
            workerEditable_.clear();
        }
        workerSnapshotRevision_ = op.revision;
        return;
    }

    if (!workerSnapshotMutable_) {
        workerEditable_ = workerSnapshot_ ? *workerSnapshot_ : std::string();
        workerSnapshotMutable_ = true;
        workerSnapshot_.reset();
    }
    const size_t start = std::min(op.startByte, workerEditable_.size());
    const size_t oldEnd = std::min(op.oldEndByte, workerEditable_.size());
    const size_t eraseCount = oldEnd >= start ? (oldEnd - start) : 0;
    workerEditable_.replace(start, eraseCount, op.insertedText);
    workerSnapshotRevision_ = op.revision;
}

void SyntaxEngine::workerLoop() {
    TSParser* bgParser = ts_parser_new();
    ts_parser_set_timeout_micros(bgParser, 0); // Unlimited budget off the JS thread
    static const std::string kEmpty;

    while (true) {
        uint64_t gen = 0;
        SyntaxLanguage jobLanguage = SyntaxLanguage::JAVASCRIPT;
        bool doParse = false;
        bool doCompact = false;
        std::deque<DocOp> ops;
        {
            std::unique_lock<std::mutex> lock(bgMutex_);
            bgCv_.wait(lock, [this]() { return stopWorker_ || hasJob_; });
            if (stopWorker_) break;
            gen = jobGen_;
            jobLanguage = jobLanguage_;
            doParse = jobParse_;
            jobParse_ = false;
            doCompact = compactQueued_;
            if (doCompact) {
                compactQueued_ = false;
                compactInFlight_ = true;
            }
            hasJob_ = false;
            ops.swap(pendingDocOps_);
            if (!doParse && !doCompact) continue;
            if (doParse) workerBusy_ = true;
        }

        for (const auto& op : ops) {
            applyDocOp(op);
        }

        TSTree* parsed = nullptr;
        if (doParse) {
            const std::string* snapshot = nullptr;
            if (workerSnapshotMutable_) {
                snapshot = &workerEditable_;
            } else if (workerSnapshot_) {
                snapshot = workerSnapshot_.get();
            }
            const std::string& source = snapshot ? *snapshot : kEmpty;
            if (source.size() <= MAX_PARSE_BYTES) {
                const TSLanguage* grammar = grammarForLanguage(jobLanguage);
                if (grammar && ts_parser_set_language(bgParser, grammar)) {
                    ts_parser_reset(bgParser);
                    parsed = ts_parser_parse_string(
                        bgParser,
                        nullptr,
                        source.data(),
                        static_cast<uint32_t>(source.size())
                    );
                }
            }
        }

        std::shared_ptr<CompactSnapshot> compactSnapshot;
        if (doCompact) {
            const std::string* snapshot = nullptr;
            if (workerSnapshotMutable_) {
                snapshot = &workerEditable_;
            } else if (workerSnapshot_) {
                snapshot = workerSnapshot_.get();
            }
            compactSnapshot = buildCompactSnapshot(
                snapshot ? *snapshot : kEmpty,
                workerSnapshotRevision_
            );
            workerSnapshot_ = compactSnapshot->content;
            workerSnapshotMutable_ = false;
            if (workerEditable_.capacity() > 262144) {
                std::string().swap(workerEditable_);
            } else {
                workerEditable_.clear();
            }
        }

        {
            std::lock_guard<std::mutex> lock(bgMutex_);
            if (doParse) workerBusy_ = false;
            if (doCompact) {
                compactInFlight_ = false;
                completedCompact_ = std::move(compactSnapshot);
                compactResultReady_.store(true, std::memory_order_release);
            }
            if (doParse) {
                const bool stale = stopWorker_ || gen < latestGen_;
                if (stale || !parsed) {
                    if (parsed) ts_tree_delete(parsed);
                } else {
                    if (completedTree_) {
                        ts_tree_delete(completedTree_);
                    }
                    completedTree_ = parsed;
                    completedGen_ = gen;
                }
            }
        }
    }

    ts_parser_delete(bgParser);
}

void SyntaxEngine::enqueueBackgroundParse() {
    if (!pieceTable_ || pieceTable_->length() == 0 || pieceTable_->length() > MAX_PARSE_BYTES) return;
    if (lastEnqueuedGen_ == currentGen_) return;
    lastEnqueuedGen_ = currentGen_;
    {
        std::lock_guard<std::mutex> lock(bgMutex_);
        latestGen_ = currentGen_;
        jobGen_ = currentGen_;
        jobLanguage_ = language_;
        jobParse_ = true;
        hasJob_ = true;
    }
    bgCv_.notify_one();
}

void SyntaxEngine::recordDocumentEdit(
    size_t startByte,
    size_t oldEndByte,
    const std::string& insertedText
) {
    if (!pieceTable_) return;
    const uint64_t revision = ++documentRevision_;
    const size_t length = pieceTable_->length();
    const bool parseEligible = length > 0 && length <= MAX_PARSE_BYTES;
    bool notify = false;
    {
        std::lock_guard<std::mutex> lock(bgMutex_);
        latestGen_ = currentGen_;
        DocOp op;
        op.type = DocOp::Type::REPLACE;
        op.revision = revision;
        op.startByte = startByte;
        op.oldEndByte = oldEndByte;
        op.insertedText = insertedText;
        pendingDocOps_.push_back(std::move(op));
        if (parseEligible) {
            jobGen_ = currentGen_;
            jobLanguage_ = language_;
            jobParse_ = true;
            hasJob_ = true;
            lastEnqueuedGen_ = currentGen_;
            notify = true;
        } else {
            jobParse_ = false;
            lastEnqueuedGen_ = 0;
            if (compactQueued_) {
                notify = true;
            } else {
                hasJob_ = false;
            }
        }
    }
    if (notify) bgCv_.notify_one();
}

void SyntaxEngine::adoptCompletedTree() {
    TSTree* ready = nullptr;
    uint64_t readyGen = 0;
    {
        std::lock_guard<std::mutex> lock(bgMutex_);
        if (completedTree_) {
            ready = completedTree_;
            readyGen = completedGen_;
            completedTree_ = nullptr;
        }
    }
    if (!ready) return;

    if (readyGen == currentGen_) {
        if (tree_) ts_tree_delete(tree_);
        tree_ = ready;
        hasDirtyTree_ = false;
        bgCatchupPending_ = false;
        pendingEdits_.clear();
        pendingEditsOverflow_ = false;
        cachedTokensValid_ = false;
    } else if (!pendingEditsOverflow_ &&
               !pendingEdits_.empty() &&
               pendingEdits_.front().gen <= readyGen + 1 &&
               pendingEdits_.back().gen == currentGen_) {
        for (const auto& pe : pendingEdits_) {
            if (pe.gen > readyGen) {
                ts_tree_edit(ready, &pe.edit);
            }
        }
        if (tree_) ts_tree_delete(tree_);
        tree_ = ready;
        hasDirtyTree_ = true;
        bgCatchupPending_ = false;
        pendingEdits_.clear();
        cachedTokensValid_ = false;
    } else {
        // Stale parse from an earlier edit generation with missing edits
        ts_tree_delete(ready);
        if (hasDirtyTree_) {
            bgCatchupPending_ = false;
        }
    }
}

void SyntaxEngine::loadDocument(std::shared_ptr<const std::string> content) {
    ++currentGen_;
    const uint64_t revision = ++documentRevision_;
    cachedTokensValid_ = false;
    pendingEdits_.clear();
    pendingEditsOverflow_ = false;
    bgCatchupPending_ = false;
    if (tree_) {
        ts_tree_delete(tree_);
        tree_ = nullptr;
    }
    const size_t length = pieceTable_ ? pieceTable_->length() : 0;
    const bool tooLarge = !pieceTable_ || length > MAX_PARSE_BYTES;
    const bool parseEligible = !tooLarge && length > 0;
    syntaxDisabledForLargeDoc_ = tooLarge;
    hasDirtyTree_ = false;
    bool notify = false;
    {
        std::lock_guard<std::mutex> lock(bgMutex_);
        if (completedTree_) {
            ts_tree_delete(completedTree_);
            completedTree_ = nullptr;
        }
        completedGen_ = 0;
        pendingDocOps_.clear();
        DocOp op;
        op.type = DocOp::Type::LOAD;
        op.revision = revision;
        op.loadSnapshot = std::move(content);
        pendingDocOps_.push_back(std::move(op));
        latestGen_ = currentGen_;
        if (completedCompact_) {
            completedCompact_.reset();
            compactResultReady_.store(false, std::memory_order_release);
        }
        compactQueued_ = false;
        jobParse_ = false;
        if (parseEligible) {
            jobGen_ = currentGen_;
            jobLanguage_ = language_;
            jobParse_ = true;
            hasJob_ = true;
            lastEnqueuedGen_ = currentGen_;
            notify = true;
        } else {
            lastEnqueuedGen_ = 0;
            hasJob_ = false;
        }
    }
    if (notify) bgCv_.notify_one();
}

void SyntaxEngine::parseFull() {
    ++currentGen_;
    cachedTokensValid_ = false;
    pendingEdits_.clear();
    pendingEditsOverflow_ = false;
    bgCatchupPending_ = false;
    if (tree_) {
        ts_tree_delete(tree_);
        tree_ = nullptr;
    }
    const size_t length = pieceTable_ ? pieceTable_->length() : 0;
    const bool tooLarge = !pieceTable_ || length > MAX_PARSE_BYTES;
    const bool parseEligible = !tooLarge && length > 0;
    syntaxDisabledForLargeDoc_ = tooLarge;
    hasDirtyTree_ = false;
    bool notify = false;
    {
        std::lock_guard<std::mutex> lock(bgMutex_);
        if (completedTree_) {
            ts_tree_delete(completedTree_);
            completedTree_ = nullptr;
        }
        completedGen_ = 0;
        latestGen_ = currentGen_;
        jobParse_ = false;
        if (parseEligible) {
            jobGen_ = currentGen_;
            jobLanguage_ = language_;
            jobParse_ = true;
            hasJob_ = true;
            lastEnqueuedGen_ = currentGen_;
            notify = true;
        } else {
            lastEnqueuedGen_ = 0;
            if (compactQueued_) {
                notify = true;
            } else {
                hasJob_ = false;
            }
        }
    }
    if (notify) bgCv_.notify_one();
}

std::shared_ptr<CompactSnapshot> SyntaxEngine::takeCompletedCompaction() {
    std::lock_guard<std::mutex> lock(bgMutex_);
    auto result = std::move(completedCompact_);
    completedCompact_.reset();
    compactResultReady_.store(false, std::memory_order_release);
    return result;
}

void SyntaxEngine::requestCompaction() {
    if (!pieceTable_) return;
    bool notify = false;
    {
        std::lock_guard<std::mutex> lock(bgMutex_);
        if (compactQueued_ || compactInFlight_ || completedCompact_) return;
        compactQueued_ = true;
        hasJob_ = true;
        notify = true;
    }
    if (notify) bgCv_.notify_one();
}

void SyntaxEngine::markDirtyEdit(
    size_t startByte,
    size_t oldEndByte,
    size_t newEndByte,
    TSPoint startPoint,
    TSPoint oldEndPoint,
    TSPoint newEndPoint,
    const std::string& insertedText
) {
    applyEditOnly(
        startByte, oldEndByte, newEndByte,
        startPoint, oldEndPoint, newEndPoint, insertedText
    );
}

void SyntaxEngine::applyEditOnly(
    size_t startByte,
    size_t oldEndByte,
    size_t newEndByte,
    TSPoint startPoint,
    TSPoint oldEndPoint,
    TSPoint newEndPoint,
    const std::string& insertedText
) {
    if (!pieceTable_) return;
    ++currentGen_;
    cachedTokensValid_ = false;
    const size_t length = pieceTable_->length();
    if (length == 0) {
        if (tree_) {
            ts_tree_delete(tree_);
            tree_ = nullptr;
        }
        pendingEdits_.clear();
        pendingEditsOverflow_ = false;
        bgCatchupPending_ = false;
        syntaxDisabledForLargeDoc_ = false;
        hasDirtyTree_ = false;
        recordDocumentEdit(startByte, oldEndByte, insertedText);
        return;
    }
    if (length > MAX_PARSE_BYTES) {
        if (tree_) {
            ts_tree_delete(tree_);
            tree_ = nullptr;
        }
        pendingEdits_.clear();
        pendingEditsOverflow_ = false;
        bgCatchupPending_ = false;
        syntaxDisabledForLargeDoc_ = true;
        hasDirtyTree_ = false;
        recordDocumentEdit(startByte, oldEndByte, insertedText);
        return;
    }

    TSInputEdit edit;
    edit.start_byte = static_cast<uint32_t>(startByte);
    edit.old_end_byte = static_cast<uint32_t>(oldEndByte);
    edit.new_end_byte = static_cast<uint32_t>(newEndByte);
    edit.start_point = startPoint;
    edit.old_end_point = oldEndPoint;
    edit.new_end_point = newEndPoint;

    const bool wasDisabled = syntaxDisabledForLargeDoc_;
    syntaxDisabledForLargeDoc_ = false;
    if (tree_) {
        ts_tree_edit(tree_, &edit);
    }
    if (wasDisabled) {
        pendingEdits_.clear();
        pendingEditsOverflow_ = true;
    } else if (!pendingEditsOverflow_) {
        if (pendingEdits_.size() < 256) {
            pendingEdits_.push_back(GenEdit{currentGen_, edit});
        } else {
            pendingEditsOverflow_ = true;
            pendingEdits_.clear();
        }
    }
    hasDirtyTree_ = true;
    recordDocumentEdit(startByte, oldEndByte, insertedText);
}

void SyntaxEngine::reparseEditedTree() {
    if (!hasDirtyTree_) return;
    if (!pieceTable_ || pieceTable_->length() == 0) return;
    if (pieceTable_->length() > MAX_PARSE_BYTES) {
        if (tree_) {
            ts_tree_delete(tree_);
            tree_ = nullptr;
        }
        pendingEdits_.clear();
        pendingEditsOverflow_ = false;
        bgCatchupPending_ = false;
        syntaxDisabledForLargeDoc_ = true;
        hasDirtyTree_ = false;
        cachedTokensValid_ = false;
        return;
    }
    syntaxDisabledForLargeDoc_ = false;
    // Never parse on the JS thread. Coalesce into a background snapshot parse;
    // while it runs, tokens come from the incrementally-edited prior tree or
    // the bounded fallback tokenizer.
    if (lastEnqueuedGen_ != currentGen_) {
        enqueueBackgroundParse();
    }
}

void SyntaxEngine::applyEditAndParse(
    size_t startByte,
    size_t oldEndByte,
    size_t newEndByte,
    TSPoint startPoint,
    TSPoint oldEndPoint,
    TSPoint newEndPoint,
    const std::string& insertedText
) {
    applyEditOnly(
        startByte, oldEndByte, newEndByte,
        startPoint, oldEndPoint, newEndPoint, insertedText
    );
    reparseEditedTree();
}

int SyntaxEngine::getSyntaxStatus() {
    if (!pieceTable_ || syntaxDisabledForLargeDoc_) return 0;
    std::lock_guard<std::mutex> lock(bgMutex_);
    if (completedTree_ && completedGen_ == currentGen_) {
        return 2; // Completed background parse ready to adopt
    }
    if (hasJob_ || workerBusy_ || bgCatchupPending_ || (hasDirtyTree_ && !tree_)) {
        return 1; // Background parse pending or in flight
    }
    return 0;
}

std::vector<SyntaxToken> SyntaxEngine::getSyntaxTokens(int startLine, int endLine) {
    if (!pieceTable_) return {};
    adoptCompletedTree();

    uint32_t minRow = static_cast<uint32_t>(std::max(0, startLine - 1));
    uint32_t maxRow = static_cast<uint32_t>(std::max(0, endLine - 1));
    if (maxRow < minRow) return {};

    if (!syntaxDisabledForLargeDoc_ && query_ && hasDirtyTree_) {
        reparseEditedTree();
    }

    if (cachedTokensValid_ && minRow == cachedMinRow_ && maxRow == cachedMaxRow_) {
        return cachedTokens_;
    }

    if (syntaxDisabledForLargeDoc_ || !query_ || !tree_) {
        cachedTokens_ = tokenizeViewportFallback(startLine, endLine);
        cachedMinRow_ = minRow;
        cachedMaxRow_ = maxRow;
        cachedTokensValid_ = true;
        return cachedTokens_;
    }

    // Sequential O(log P + rowSpan) line bounds lookup
    auto lineBounds = pieceTable_->getLineByteBoundsRange(minRow, maxRow);
    const uint32_t rowSpan = static_cast<uint32_t>(lineBounds.size());
    if (rowSpan == 0) return {};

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
        auto [bStart, bEnd] = lineBounds[i];
        if (bEnd > bStart && (bEnd - bStart) > MAX_TOKENIZE_LINE_BYTES) {
            rows[i].initialized = true;
            rows[i].oversized = true;
        } else {
            anyHighlightableRow = true;
        }
    }
    if (!anyHighlightableRow) {
        cachedTokens_.clear();
        cachedMinRow_ = minRow;
        cachedMaxRow_ = maxRow;
        cachedTokensValid_ = true;
        return cachedTokens_;
    }

    // Batch-fetch all highlightable line texts in one piece-table traversal instead
    // of an O(log P) random lookup per row.
    auto lineTexts = pieceTable_->getLinesFromBounds(lineBounds, MAX_TOKENIZE_LINE_BYTES);
    for (uint32_t i = 0; i < rowSpan; ++i) {
        if (!rows[i].oversized) {
            rows[i].text = std::move(lineTexts[i]);
        }
    }

    auto rowInfo = [&](uint32_t r) -> RowInfo& {
        uint32_t idx = r - minRow;
        RowInfo& ri = rows[idx];
        if (ri.initialized) return ri;
        ri.initialized = true;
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
    ts_query_cursor_set_match_limit(cursor, 4096);

    uint32_t effectiveMaxRow = minRow + rowSpan - 1;
    TSPoint start_point = {minRow, 0};
    TSPoint end_point = {effectiveMaxRow + 1, 0};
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
            uint32_t rEnd = std::min(end.row, effectiveMaxRow);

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

    std::vector<SyntaxToken> tokens;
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

    cachedTokens_ = std::move(tokens);
    cachedMinRow_ = minRow;
    cachedMaxRow_ = maxRow;
    cachedTokensValid_ = true;
    return cachedTokens_;
}

std::vector<SyntaxToken> SyntaxEngine::tokenizeViewportFallback(int startLine, int endLine) {
    std::vector<SyntaxToken> tokens;
    if (!pieceTable_) return tokens;

    const auto& keywords = fallbackKeywordsForLanguage(language_);

    uint32_t minRow = static_cast<uint32_t>(std::max(0, startLine - 1));
    uint32_t maxRow = static_cast<uint32_t>(std::max(0, endLine - 1));
    size_t lc = pieceTable_->lineCount();
    if (lc == 0 || minRow >= lc) return tokens;
    maxRow = std::min<uint32_t>(maxRow, static_cast<uint32_t>(lc - 1));

    auto lineBounds = pieceTable_->getLineByteBoundsRange(minRow, maxRow);
    auto lineTexts = pieceTable_->getLinesFromBounds(lineBounds, MAX_TOKENIZE_LINE_BYTES);
    for (uint32_t idxRow = 0; idxRow < lineBounds.size(); ++idxRow) {
        auto [bStart, bEnd] = lineBounds[idxRow];
        if (bEnd <= bStart || (bEnd - bStart) > MAX_TOKENIZE_LINE_BYTES) continue;

        uint32_t r = minRow + idxRow;
        const std::string& line = lineTexts[idxRow];
        const size_t n = line.size();
        const double lineNum = static_cast<double>(r + 1);

        // Build UTF-8 byte -> UTF-16 column map only if non-ASCII
        bool ascii = true;
        for (unsigned char c : line) {
            if (c >= 0x80) { ascii = false; break; }
        }
        std::vector<uint32_t> u16map;
        if (!ascii) {
            u16map.assign(n + 1, 0);
            uint32_t col = 0;
            size_t idx = 0;
            while (idx < n) {
                unsigned char c = static_cast<unsigned char>(line[idx]);
                size_t step = c < 0x80 ? 1 : (c & 0xE0) == 0xC0 ? 2 : (c & 0xF0) == 0xE0 ? 3 : (c & 0xF8) == 0xF0 ? 4 : 1;
                uint32_t units = (step == 4) ? 2 : 1;
                for (size_t k = 0; k < step && idx + k <= n; ++k) u16map[idx + k] = col;
                idx += step;
                col += units;
                if (idx > n) idx = n;
            }
            u16map[n] = col;
        }
        auto toCol = [&](size_t byteOff) -> double {
            return ascii ? static_cast<double>(byteOff) : static_cast<double>(u16map[std::min(byteOff, n)]);
        };

        size_t i = 0;
        while (i < n) {
            char c = line[i];

            // Line comment //
            if (c == '/' && i + 1 < n && line[i + 1] == '/') {
                tokens.emplace_back(lineNum, toCol(i), toCol(n), "comment");
                break;
            }
            // Block comment /* ... */ on same line
            if (c == '/' && i + 1 < n && line[i + 1] == '*') {
                size_t start = i;
                i += 2;
                while (i + 1 < n && !(line[i] == '*' && line[i + 1] == '/')) i++;
                i = (i + 1 < n) ? (i + 2) : n;
                tokens.emplace_back(lineNum, toCol(start), toCol(i), "comment");
                continue;
            }
            // Strings: '...', "...", `...`
            if (c == '\'' || c == '"' || c == '`') {
                char quote = c;
                size_t start = i++;
                while (i < n) {
                    if (line[i] == '\\' && i + 1 < n) { i += 2; continue; }
                    if (line[i] == quote) { i++; break; }
                    i++;
                }
                const char* tokenType = "string";
                if (language_ == SyntaxLanguage::JSON) {
                    size_t j = i;
                    while (j < n && (line[j] == ' ' || line[j] == '\t')) ++j;
                    if (j < n && line[j] == ':') tokenType = "property";
                }
                tokens.emplace_back(lineNum, toCol(start), toCol(i), tokenType);
                continue;
            }
            // Numbers
            if (std::isdigit(static_cast<unsigned char>(c))) {
                size_t start = i++;
                while (i < n && (std::isalnum(static_cast<unsigned char>(line[i])) || line[i] == '.' || line[i] == '_')) i++;
                tokens.emplace_back(lineNum, toCol(start), toCol(i), "number");
                continue;
            }
            // Identifiers / Keywords / Function calls
            if (std::isalpha(static_cast<unsigned char>(c)) || c == '_' || c == '$') {
                size_t start = i++;
                while (i < n && (std::isalnum(static_cast<unsigned char>(line[i])) || line[i] == '_' || line[i] == '$')) i++;
                std::string word = line.substr(start, i - start);
                if (keywords.count(word)) {
                    tokens.emplace_back(lineNum, toCol(start), toCol(i), "keyword");
                } else {
                    size_t j = i;
                    while (j < n && line[j] == ' ') j++;
                    if (j < n && line[j] == '(') {
                        tokens.emplace_back(lineNum, toCol(start), toCol(i), "function");
                    } else if (start > 0 && line[start - 1] == '.') {
                        tokens.emplace_back(lineNum, toCol(start), toCol(i), "property");
                    } else {
                        tokens.emplace_back(lineNum, toCol(start), toCol(i), "variable");
                    }
                }
                continue;
            }
            i++;
        }
    }
    return tokens;
}

} // namespace margelo::nitro::editorengine

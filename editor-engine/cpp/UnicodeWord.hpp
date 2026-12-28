#pragma once

#include <cstddef>
#include <cstdint>

namespace margelo::nitro::editorengine::unicode_word {

struct DecodedChar {
    uint32_t codePoint = 0xFFFD;
    uint32_t length = 0;
    bool valid = false;
};

inline DecodedChar decodeAt(const char* data, size_t size, size_t index) {
    if (index >= size) return {};
    const unsigned char lead = static_cast<unsigned char>(data[index]);
    if (lead < 0x80) {
        return DecodedChar{lead, 1, true};
    }

    uint32_t length = 0;
    uint32_t cp = 0;
    uint32_t minCp = 0;
    if ((lead & 0xE0) == 0xC0) {
        length = 2;
        cp = lead & 0x1F;
        minCp = 0x80;
    } else if ((lead & 0xF0) == 0xE0) {
        length = 3;
        cp = lead & 0x0F;
        minCp = 0x800;
    } else if ((lead & 0xF8) == 0xF0) {
        length = 4;
        cp = lead & 0x07;
        minCp = 0x10000;
    } else {
        return DecodedChar{lead, 1, false};
    }

    if (index + length > size) {
        return DecodedChar{lead, 1, false};
    }
    for (uint32_t i = 1; i < length; ++i) {
        const unsigned char cont = static_cast<unsigned char>(data[index + i]);
        if ((cont & 0xC0) != 0x80) {
            return DecodedChar{lead, 1, false};
        }
        cp = (cp << 6) | (cont & 0x3F);
    }
    if (cp < minCp || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) {
        return DecodedChar{lead, 1, false};
    }
    return DecodedChar{cp, length, true};
}

/**
 * Identifier-like word code points: letters, numbers, combining marks and
 * connector punctuation. Deliberately excludes emoji, symbols and punctuation
 * so word selection and whole-word search behave sensibly in mixed text.
 */
inline bool isWordCodePoint(uint32_t cp) {
    if (cp < 0x80) {
        return (cp >= '0' && cp <= '9') || (cp >= 'A' && cp <= 'Z') ||
               (cp >= 'a' && cp <= 'z') || cp == '_';
    }

    // Latin-1 letters and Latin Extended / IPA blocks.
    if ((cp >= 0x00C0 && cp <= 0x00D6) || (cp >= 0x00D8 && cp <= 0x00F6) ||
        (cp >= 0x00F8 && cp <= 0x02FF)) {
        return cp != 0x00D7 && cp != 0x00F7;
    }
    if (cp == 0x00AA || cp == 0x00B5 || cp == 0x00BA) return true;

    // Combining marks used with identifiers across scripts.
    if ((cp >= 0x0300 && cp <= 0x036F) || (cp >= 0x0483 && cp <= 0x0489) ||
        (cp >= 0x1AB0 && cp <= 0x1AFF) || (cp >= 0x1DC0 && cp <= 0x1DFF) ||
        (cp >= 0x20D0 && cp <= 0x20FF) || (cp >= 0xFE20 && cp <= 0xFE2F)) {
        return true;
    }

    // Greek and Coptic (minus punctuation/symbols).
    if (cp >= 0x0370 && cp <= 0x03FF) {
        if (cp == 0x0374 || cp == 0x0375 || cp == 0x037E || cp == 0x0384 ||
            cp == 0x0385 || cp == 0x0387 || cp == 0x03F6) {
            return false;
        }
        return true;
    }

    // Cyrillic.
    if ((cp >= 0x0400 && cp <= 0x052F) || (cp >= 0x1C80 && cp <= 0x1C8F) ||
        (cp >= 0x2DE0 && cp <= 0x2DFF) || (cp >= 0xA640 && cp <= 0xA69F)) {
        return true;
    }

    // Armenian.
    if ((cp >= 0x0531 && cp <= 0x0556) || cp == 0x0559 ||
        (cp >= 0x0560 && cp <= 0x0588) || (cp >= 0x058A && cp <= 0x058A)) {
        return true;
    }

    // Hebrew letters and combining marks (punctuation excluded).
    if ((cp >= 0x0591 && cp <= 0x05BD) || cp == 0x05BF ||
        (cp >= 0x05C1 && cp <= 0x05C2) || (cp >= 0x05C4 && cp <= 0x05C5) ||
        cp == 0x05C7 || (cp >= 0x05D0 && cp <= 0x05EA) ||
        (cp >= 0x05EF && cp <= 0x05F2)) {
        return true;
    }

    // Arabic, Syriac, Thaana, NKo, Samaritan, Mandaic, Arabic Extended.
    if ((cp >= 0x0610 && cp <= 0x061A) || (cp >= 0x0620 && cp <= 0x065F) ||
        (cp >= 0x0660 && cp <= 0x0669) || (cp >= 0x066E && cp <= 0x06D3) ||
        cp == 0x06D5 || (cp >= 0x06D6 && cp <= 0x06DC) ||
        (cp >= 0x06DF && cp <= 0x06E4) || (cp >= 0x06E7 && cp <= 0x06E8) ||
        (cp >= 0x06EA && cp <= 0x06ED) || (cp >= 0x06EE && cp <= 0x06EF) ||
        (cp >= 0x06F0 && cp <= 0x06F9) || (cp >= 0x06FA && cp <= 0x06FC) ||
        cp == 0x06FF || (cp >= 0x0710 && cp <= 0x072F) ||
        (cp >= 0x074D && cp <= 0x07A5) || (cp >= 0x07B1 && cp <= 0x07BF) ||
        (cp >= 0x07C0 && cp <= 0x07EA) || (cp >= 0x07F4 && cp <= 0x07F5) ||
        cp == 0x07FA || (cp >= 0x0800 && cp <= 0x0815) ||
        (cp >= 0x0840 && cp <= 0x0858) || (cp >= 0x0860 && cp <= 0x086A) ||
        (cp >= 0x0870 && cp <= 0x0887) || (cp >= 0x0889 && cp <= 0x088E) ||
        (cp >= 0x08A0 && cp <= 0x08C9)) {
        return true;
    }

    // Indic scripts (letters, marks and native digits; exclude danda punctuation).
    if (cp >= 0x0900 && cp <= 0x0DFF) {
        if (cp == 0x0964 || cp == 0x0965 || cp == 0x0970 || cp == 0x0DF4) return false;
        return true;
    }

    // Thai, Lao, Tibetan, Myanmar and neighbouring scripts.
    if ((cp >= 0x0E01 && cp <= 0x0E3A) || (cp >= 0x0E40 && cp <= 0x0E5B) ||
        (cp >= 0x0E81 && cp <= 0x0EDF) || (cp >= 0x0F00 && cp <= 0x0F6C) ||
        (cp >= 0x1000 && cp <= 0x109F)) {
        return true;
    }

    // Georgian, Ethiopic, Cherokee, Canadian Aboriginal, Ogham, Runic, Khmer, Mongolian.
    if ((cp >= 0x10A0 && cp <= 0x10FF) || (cp >= 0x1200 && cp <= 0x139F) ||
        (cp >= 0x13A0 && cp <= 0x13FF) || (cp >= 0x1400 && cp <= 0x167F) ||
        (cp >= 0x1681 && cp <= 0x169A) || (cp >= 0x16A0 && cp <= 0x16EA) ||
        (cp >= 0x16EE && cp <= 0x16F8) || (cp >= 0x1700 && cp <= 0x18DF) ||
        (cp >= 0x1A00 && cp <= 0x1CFF)) {
        return true;
    }

    // Latin Extended Additional / Greek Extended.
    if (cp >= 0x1E00 && cp <= 0x1FFF) return true;

    // CJK, Kana, Hangul, Bopomofo and fullwidth alphanumerics.
    if ((cp >= 0x2E80 && cp <= 0x2FFF) || (cp >= 0x3005 && cp <= 0x3007) ||
        (cp >= 0x3021 && cp <= 0x3029) || (cp >= 0x3031 && cp <= 0x3035) ||
        (cp >= 0x3038 && cp <= 0x303C) || (cp >= 0x3041 && cp <= 0x3096) ||
        (cp >= 0x309D && cp <= 0x309F) || (cp >= 0x30A1 && cp <= 0x30FA) ||
        (cp >= 0x30FC && cp <= 0x30FF) || (cp >= 0x3105 && cp <= 0x312F) ||
        (cp >= 0x3131 && cp <= 0x318E) || (cp >= 0x3190 && cp <= 0x31BF) ||
        (cp >= 0x31F0 && cp <= 0x31FF) || (cp >= 0x3400 && cp <= 0x4DBF) ||
        (cp >= 0x4E00 && cp <= 0x9FFF) || (cp >= 0xA000 && cp <= 0xA4CF) ||
        (cp >= 0xAC00 && cp <= 0xD7AF) || (cp >= 0xF900 && cp <= 0xFAFF) ||
        (cp >= 0xFF10 && cp <= 0xFF19) || (cp >= 0xFF21 && cp <= 0xFF3A) ||
        (cp >= 0xFF41 && cp <= 0xFF5A) || (cp >= 0xFF66 && cp <= 0xFFDC) ||
        (cp >= 0x1B000 && cp <= 0x1B16F) || (cp >= 0x20000 && cp <= 0x3FFFF)) {
        return true;
    }

    // Mathematical alphanumeric symbols.
    if (cp >= 0x1D400 && cp <= 0x1D7FF) return true;

    return false;
}

inline bool isWordAt(const std::string& text, size_t index) {
    if (index >= text.size()) return false;
    const DecodedChar decoded = decodeAt(text.data(), text.size(), index);
    return decoded.valid && decoded.length > 0 && isWordCodePoint(decoded.codePoint);
}

/** True if the code point immediately before byte index is not a word code point. */
inline bool isWordBoundaryLeft(const std::string& text, size_t index) {
    if (index == 0) return true;
    if (index > text.size()) return true;
    size_t lead = index - 1;
    // UTF-8 continuation bytes have the form 10xxxxxx; walk back to the lead byte.
    for (int hops = 0; hops < 3 && lead > 0 &&
                        (static_cast<unsigned char>(text[lead]) & 0xC0) == 0x80;
         ++hops) {
        --lead;
    }
    return !isWordAt(text, lead);
}

/** True if the code point at byte index is not a word code point. */
inline bool isWordBoundaryRight(const std::string& text, size_t index) {
    if (index >= text.size()) return true;
    return !isWordAt(text, index);
}

} // namespace margelo::nitro::editorengine::unicode_word

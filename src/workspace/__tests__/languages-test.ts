import {
  defaultExtensionForLanguage,
  detectLanguageFromFilename,
  languageDisplayName,
  mimeTypeForLanguage,
  normalizeDocumentName,
  sanitizeFileName,
} from "../languages";

describe("workspace language helpers", () => {
  test("detects language from common code file extensions", () => {
    expect(detectLanguageFromFilename("main.ts")).toBe("typescript");
    expect(detectLanguageFromFilename("Component.TSX")).toBe("typescript");
    expect(detectLanguageFromFilename("module.mjs")).toBe("javascript");
    expect(detectLanguageFromFilename("config.json")).toBe("json");
    expect(detectLanguageFromFilename("notes.txt")).toBe("javascript");
    expect(detectLanguageFromFilename("README")).toBe("javascript");
  });

  test("exposes labels, extensions and mime types", () => {
    expect(languageDisplayName("typescript")).toBe("TypeScript");
    expect(languageDisplayName("javascript")).toBe("JavaScript");
    expect(languageDisplayName("json")).toBe("JSON");
    expect(defaultExtensionForLanguage("typescript")).toBe(".ts");
    expect(defaultExtensionForLanguage("json")).toBe(".json");
    expect(mimeTypeForLanguage("json")).toBe("application/json");
  });

  test("sanitizes unsafe file names and strips path components", () => {
    expect(sanitizeFileName("  ../../evil.ts  ")).toBe("evil.ts");
    expect(sanitizeFileName("notes: final?.json")).toBe("notes final.json");
    expect(sanitizeFileName("...")).toBe("untitled");
    expect(sanitizeFileName("   ", "fallback.txt")).toBe("fallback.txt");
    expect(sanitizeFileName("folder\\nested\\app.js")).toBe("app.js");
  });

  test("normalizes document names with default extension only when missing", () => {
    expect(normalizeDocumentName("notes", "typescript")).toBe("notes.ts");
    expect(normalizeDocumentName("notes", "json")).toBe("notes.json");
    expect(normalizeDocumentName("notes.md", "typescript")).toBe("notes.md");
    expect(normalizeDocumentName("  ../", "javascript")).toBe("untitled.js");
  });
});

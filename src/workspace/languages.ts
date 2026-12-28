import type { SyntaxLanguage } from "editor-engine";

export const LANGUAGE_LABELS: Record<SyntaxLanguage, string> = {
  javascript: "JavaScript",
  typescript: "TypeScript",
  json: "JSON",
};

const DEFAULT_EXTENSIONS: Record<SyntaxLanguage, string> = {
  javascript: ".js",
  typescript: ".ts",
  json: ".json",
};

const MIME_TYPES: Record<SyntaxLanguage, string> = {
  javascript: "text/javascript",
  typescript: "text/plain",
  json: "application/json",
};

const EXTENSION_LANGUAGE: Record<string, SyntaxLanguage> = {
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".json": "json",
  ".jsonc": "json",
};

export function detectLanguageFromFilename(filename: string): SyntaxLanguage {
  const dot = filename.lastIndexOf(".");
  if (dot < 0) return "javascript";
  const extension = filename.slice(dot).toLowerCase();
  return EXTENSION_LANGUAGE[extension] ?? "javascript";
}

export function defaultExtensionForLanguage(language: SyntaxLanguage): string {
  return DEFAULT_EXTENSIONS[language];
}

export function mimeTypeForLanguage(language: SyntaxLanguage): string {
  return MIME_TYPES[language];
}

export function languageDisplayName(language: SyntaxLanguage): string {
  return LANGUAGE_LABELS[language];
}

/**
 * Strip path components and characters that are invalid or unsafe in a file name.
 * Returns a non-empty fallback when the input is empty.
 */
export function sanitizeFileName(rawName: string, fallback = "untitled"): string {
  const base = rawName.trim().split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .replace(/[\u0000-\u001F\u007F<>:"|?*]/g, "")
    .replace(/^\.+$/, "")
    .trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

/**
 * Normalize a user-entered file name, adding the language's default extension
 * only when the name has no extension at all.
 */
export function normalizeDocumentName(rawName: string, language: SyntaxLanguage): string {
  const safe = sanitizeFileName(rawName, `untitled${defaultExtensionForLanguage(language)}`);
  if (safe.includes(".")) return safe;
  return `${safe}${defaultExtensionForLanguage(language)}`;
}

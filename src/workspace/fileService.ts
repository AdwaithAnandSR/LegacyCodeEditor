import * as DocumentPicker from "expo-document-picker";
import { Directory, File, FileMode, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";

import { persistDocumentUriAccess } from "./documentAccess";
import {
  detectLanguageFromFilename,
  mimeTypeForLanguage,
  normalizeDocumentName,
  sanitizeFileName,
} from "./languages";
import { displayNameFromUri } from "./pathUtils";

export const APP_DOCUMENTS_FOLDER_NAME = "App Documents";

export const MAX_OPEN_FILE_BYTES = 16 * 1024 * 1024;

export type FileErrorCode =
  | "pick-failed"
  | "too-large"
  | "read-failed"
  | "binary-file"
  | "write-failed"
  | "share-unavailable"
  | "share-failed";

export class FileOperationError extends Error {
  readonly code: FileErrorCode;

  constructor(code: FileErrorCode, message: string) {
    super(message);
    this.name = "FileOperationError";
    this.code = code;
  }
}

export interface PickedTextDocument {
  uri: string;
  name: string;
  content: string;
  size: number;
  canWrite: boolean;
}

export interface ReadTextDocument {
  content: string;
  size: number;
}

export interface SavedTextDocument {
  uri: string;
  name: string;
  size: number;
}

export function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }
  return fallback;
}

export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function encodeUtf8(text: string): Uint8Array {
  const bytes = new Uint8Array(utf8ByteLength(text));
  let offset = 0;

  for (let i = 0; i < text.length; i++) {
    let codePoint = text.charCodeAt(i);
    if (codePoint >= 0xd800 && codePoint <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        codePoint = 0x10000 + ((codePoint - 0xd800) << 10) + (next - 0xdc00);
        i++;
      } else {
        codePoint = 0xfffd;
      }
    } else if (codePoint >= 0xdc00 && codePoint <= 0xdfff) {
      codePoint = 0xfffd;
    }

    if (codePoint < 0x80) {
      bytes[offset++] = codePoint;
    } else if (codePoint < 0x800) {
      bytes[offset++] = 0xc0 | (codePoint >> 6);
      bytes[offset++] = 0x80 | (codePoint & 0x3f);
    } else if (codePoint < 0x10000) {
      bytes[offset++] = 0xe0 | (codePoint >> 12);
      bytes[offset++] = 0x80 | ((codePoint >> 6) & 0x3f);
      bytes[offset++] = 0x80 | (codePoint & 0x3f);
    } else {
      bytes[offset++] = 0xf0 | (codePoint >> 18);
      bytes[offset++] = 0x80 | ((codePoint >> 12) & 0x3f);
      bytes[offset++] = 0x80 | ((codePoint >> 6) & 0x3f);
      bytes[offset++] = 0x80 | (codePoint & 0x3f);
    }
  }

  return bytes;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function validateTextContent(content: string): void {
  if (content.includes("\u0000")) {
    throw new FileOperationError(
      "binary-file",
      "This file appears to be binary and cannot be opened as text.",
    );
  }
}

function ensureTooLargeMessage(size: number): string {
  return `File is too large to open (${formatFileSize(size)}). Maximum size is ${formatFileSize(
    MAX_OPEN_FILE_BYTES,
  )}.`;
}

export async function pickTextDocument(): Promise<PickedTextDocument | null> {
  let result: DocumentPicker.DocumentPickerResult;
  try {
    result = await DocumentPicker.getDocumentAsync({
      type: "*/*",
      copyToCacheDirectory: false,
      multiple: false,
    });
  } catch (error) {
    throw new FileOperationError(
      "pick-failed",
      `Could not open the file picker: ${getErrorMessage(error, "unknown error")}`,
    );
  }

  if (result.canceled) return null;
  const asset = result.assets[0];
  if (!asset) return null;

  if (asset.size !== undefined && asset.size > MAX_OPEN_FILE_BYTES) {
    throw new FileOperationError("too-large", ensureTooLargeMessage(asset.size));
  }

  const { content, size } = await readTextDocumentContent(asset.uri, asset.name);
  // Only retain the grant after the document has been validated so failed
  // opens do not leave behind persisted URI permissions.
  const access = persistDocumentUriAccess(asset.uri);

  return {
    uri: asset.uri,
    name: sanitizeFileName(asset.name, "untitled"),
    content,
    size,
    canWrite: access?.canWrite ?? true,
  };
}

/**
 * Read and validate a text document from any Expo FileSystem-compatible URI,
 * including Android SAF `content://` documents.
 */
export async function readTextDocumentContent(
  uri: string,
  name: string,
): Promise<ReadTextDocument> {
  const file = new File(uri);
  // Check byte metadata before decoding so oversized files are not loaded into
  // a JS string first.
  const metadataSize = file.size;
  if (typeof metadataSize === "number" && metadataSize > MAX_OPEN_FILE_BYTES) {
    throw new FileOperationError("too-large", ensureTooLargeMessage(metadataSize));
  }

  let content: string;
  try {
    content = await file.text();
  } catch (error) {
    throw new FileOperationError(
      "read-failed",
      `Could not read "${name}": ${getErrorMessage(error, "unknown error")}`,
    );
  }

  const actualSize = utf8ByteLength(content);
  if (actualSize > MAX_OPEN_FILE_BYTES) {
    throw new FileOperationError("too-large", ensureTooLargeMessage(actualSize));
  }
  validateTextContent(content);

  return { content, size: actualSize };
}

export function writeTextToUri(uri: string, content: string): void {
  try {
    // Android SAF `content://` writes opened with mode "w" may overwrite in place
    // without truncating, leaving stale trailing bytes when the new content is
    // shorter. Open with truncate mode and write UTF-8 bytes through the handle
    // so the document ends exactly at the new content.
    const handle = new File(uri).open(FileMode.Truncate);
    try {
      handle.writeBytes(encodeUtf8(content));
    } finally {
      handle.close();
    }
  } catch (error) {
    throw new FileOperationError(
      "write-failed",
      `Could not save file: ${getErrorMessage(error, "unknown error")}`,
    );
  }
}

export function ensureAppDocumentsDirectory(): Directory {
  const directory = new Directory(Paths.document, "documents");
  if (!directory.exists) {
    directory.create({ intermediates: true, idempotent: true });
  }
  return directory;
}

export function getAppDocumentsFolder(): { uri: string; name: string } {
  const directory = ensureAppDocumentsDirectory();
  return { uri: directory.uri, name: APP_DOCUMENTS_FOLDER_NAME };
}

export function saveTextDocumentToDirectory(
  directoryUri: string,
  rawName: string,
  content: string,
  language: Parameters<typeof normalizeDocumentName>[1],
): SavedTextDocument {
  const name = normalizeDocumentName(rawName, language);
  try {
    const directory = new Directory(directoryUri);
    if (!directory.exists) {
      throw new Error("The selected folder is no longer available.");
    }
    const lowerName = name.toLowerCase();
    const existing = directory
      .list()
      .find((entry) => displayNameFromUri(entry.uri).toLowerCase() === lowerName);
    if (existing instanceof Directory) {
      throw new Error(`A folder named "${name}" already exists in this location.`);
    }

    const fileUri =
      existing?.uri ??
      directory
        .createFile(name, mimeTypeForLanguage(detectLanguageFromFilename(name)))
        .uri;
    writeTextToUri(fileUri, content);
    return {
      uri: fileUri,
      name: displayNameFromUri(fileUri) || name,
      size: utf8ByteLength(content),
    };
  } catch (error) {
    if (error instanceof FileOperationError) throw error;
    throw new FileOperationError(
      "write-failed",
      `Could not save "${name}": ${getErrorMessage(error, "unknown error")}`,
    );
  }
}

export function saveTextDocumentAs(
  rawName: string,
  content: string,
  language: Parameters<typeof normalizeDocumentName>[1],
): SavedTextDocument {
  const directory = ensureAppDocumentsDirectory();
  return saveTextDocumentToDirectory(directory.uri, rawName, content, language);
}

export async function exportTextDocument(
  rawName: string,
  content: string,
  language: Parameters<typeof normalizeDocumentName>[1],
): Promise<string> {
  const name = normalizeDocumentName(rawName, language);
  let exportUri: string;
  try {
    const directory = new Directory(Paths.cache, "exports");
    if (!directory.exists) {
      directory.create({ intermediates: true, idempotent: true });
    }
    const file = new File(directory, name);
    file.write(content);
    exportUri = file.uri;
  } catch (error) {
    throw new FileOperationError(
      "write-failed",
      `Could not prepare "${name}" for export: ${getErrorMessage(error, "unknown error")}`,
    );
  }

  try {
    const available = await Sharing.isAvailableAsync();
    if (!available) {
      throw new FileOperationError(
        "share-unavailable",
        "Sharing is not available on this device.",
      );
    }
    await Sharing.shareAsync(exportUri, {
      mimeType: mimeTypeForLanguage(language),
      dialogTitle: `Export ${name}`,
    });
    return exportUri;
  } catch (error) {
    if (error instanceof FileOperationError) throw error;
    throw new FileOperationError(
      "share-failed",
      `Could not open the share sheet: ${getErrorMessage(error, "unknown error")}`,
    );
  }
}

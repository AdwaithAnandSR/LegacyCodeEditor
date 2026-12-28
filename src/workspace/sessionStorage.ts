import { createMMKV } from "react-native-mmkv";
import type { SyntaxLanguage } from "editor-engine";

export const WORKSPACE_SESSION_VERSION = 1 as const;
export const WORKSPACE_SESSION_KEY = "workspace.session.v1";

const SESSION_STORAGE_ID = "legacy-code-editor.session";
const MAX_PERSISTED_DOCUMENTS = 100;
const SESSION_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const SUPPORTED_LANGUAGES: ReadonlySet<string> = new Set([
  "javascript",
  "typescript",
  "json",
]);

export interface PersistedDocumentSession {
  id: string;
  title: string;
  uri: string | null;
  language: SyntaxLanguage;
  isDirty: boolean;
  canWrite: boolean;
  hasDraft: boolean;
  cursorLine?: number;
  cursorColumn?: number;
  scrollX?: number;
  scrollY?: number;
}

export interface PersistedWorkspaceSession {
  version: typeof WORKSPACE_SESSION_VERSION;
  activeId: string | null;
  untitledCounter: number;
  documents: PersistedDocumentSession[];
}

interface SessionStorageDriver {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
  remove(key: string): void;
}

const mmkv = createMMKV({ id: SESSION_STORAGE_ID });

const defaultDriver: SessionStorageDriver = {
  getString: (key) => mmkv.getString(key),
  set: (key, value) => mmkv.set(key, value),
  remove: (key) => {
    mmkv.remove(key);
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSyntaxLanguage(value: unknown): value is SyntaxLanguage {
  return typeof value === "string" && SUPPORTED_LANGUAGES.has(value);
}

function optionalNonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0
    ? value
    : undefined;
}

function optionalPositiveInteger(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1
    ? value
    : undefined;
}

function optionalNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

export function parseWorkspaceSession(raw: string | null): PersistedWorkspaceSession | null {
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.version !== WORKSPACE_SESSION_VERSION) {
    return null;
  }
  if (!Array.isArray(parsed.documents)) {
    return null;
  }

  const documents: PersistedDocumentSession[] = [];
  const seenIds = new Set<string>();

  for (const rawDocument of parsed.documents) {
    if (documents.length >= MAX_PERSISTED_DOCUMENTS) break;
    if (!isRecord(rawDocument)) continue;

    const id = rawDocument.id;
    if (typeof id !== "string" || !SESSION_ID_PATTERN.test(id) || seenIds.has(id)) {
      continue;
    }

    const rawTitle = typeof rawDocument.title === "string" ? rawDocument.title.trim() : "";
    if (!rawTitle) continue;

    const rawUri = rawDocument.uri;
    if (rawUri !== null && (typeof rawUri !== "string" || rawUri.length === 0)) {
      continue;
    }
    if (!isSyntaxLanguage(rawDocument.language)) continue;

    const document: PersistedDocumentSession = {
      id,
      title: rawTitle.slice(0, 255),
      uri: rawUri === null ? null : rawUri.slice(0, 4096),
      language: rawDocument.language,
      isDirty: rawDocument.isDirty === true,
      canWrite: typeof rawDocument.canWrite === "boolean" ? rawDocument.canWrite : true,
      hasDraft: rawDocument.hasDraft === true,
    };

    const cursorLine = optionalPositiveInteger(rawDocument.cursorLine);
    const cursorColumn = optionalNonNegativeInteger(rawDocument.cursorColumn);
    if (cursorLine !== undefined && cursorColumn !== undefined) {
      document.cursorLine = cursorLine;
      document.cursorColumn = cursorColumn;
    }

    const scrollX = optionalNonNegativeNumber(rawDocument.scrollX);
    const scrollY = optionalNonNegativeNumber(rawDocument.scrollY);
    if (scrollX !== undefined && scrollY !== undefined) {
      document.scrollX = scrollX;
      document.scrollY = scrollY;
    }

    seenIds.add(id);
    documents.push(document);
  }

  const activeId =
    typeof parsed.activeId === "string" && seenIds.has(parsed.activeId)
      ? parsed.activeId
      : null;
  const untitledCounter = optionalNonNegativeInteger(parsed.untitledCounter) ?? 0;

  return {
    version: WORKSPACE_SESSION_VERSION,
    activeId,
    untitledCounter,
    documents,
  };
}

export function readWorkspaceSession(
  driver: SessionStorageDriver = defaultDriver,
): PersistedWorkspaceSession | null {
  try {
    return parseWorkspaceSession(driver.getString(WORKSPACE_SESSION_KEY) ?? null);
  } catch (error) {
    console.warn("Failed to read workspace session", error);
    return null;
  }
}

export function writeWorkspaceSession(
  session: PersistedWorkspaceSession,
  driver: SessionStorageDriver = defaultDriver,
): void {
  try {
    driver.set(WORKSPACE_SESSION_KEY, JSON.stringify(session));
  } catch (error) {
    console.warn("Failed to save workspace session", error);
  }
}

export function clearWorkspaceSession(
  driver: SessionStorageDriver = defaultDriver,
): void {
  try {
    driver.remove(WORKSPACE_SESSION_KEY);
  } catch (error) {
    console.warn("Failed to clear workspace session", error);
  }
}

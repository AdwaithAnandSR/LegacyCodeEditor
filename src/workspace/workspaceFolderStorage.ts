import { createMMKV } from "react-native-mmkv";

export const WORKSPACE_FOLDER_VERSION = 1 as const;
export const WORKSPACE_FOLDER_KEY = "workspace.folder.v1";

const FOLDER_STORAGE_ID = "legacy-code-editor.workspace";
const MAX_URI_LENGTH = 4096;
const MAX_NAME_LENGTH = 255;

export interface PersistedWorkspaceFolder {
  version: typeof WORKSPACE_FOLDER_VERSION;
  uri: string;
  name: string;
}

interface FolderStorageDriver {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
  remove(key: string): void;
}

const mmkv = createMMKV({ id: FOLDER_STORAGE_ID });

const defaultDriver: FolderStorageDriver = {
  getString: (key) => mmkv.getString(key),
  set: (key, value) => mmkv.set(key, value),
  remove: (key) => {
    mmkv.remove(key);
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseWorkspaceFolder(
  raw: string | null,
): PersistedWorkspaceFolder | null {
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.version !== WORKSPACE_FOLDER_VERSION) {
    return null;
  }

  const uri = typeof parsed.uri === "string" ? parsed.uri.trim() : "";
  const name = typeof parsed.name === "string" ? parsed.name.trim() : "";
  if (!uri || !name) return null;

  return {
    version: WORKSPACE_FOLDER_VERSION,
    uri: uri.slice(0, MAX_URI_LENGTH),
    name: name.slice(0, MAX_NAME_LENGTH),
  };
}

export function readWorkspaceFolder(
  driver: FolderStorageDriver = defaultDriver,
): PersistedWorkspaceFolder | null {
  try {
    return parseWorkspaceFolder(driver.getString(WORKSPACE_FOLDER_KEY) ?? null);
  } catch (error) {
    console.warn("Failed to read workspace folder", error);
    return null;
  }
}

export function writeWorkspaceFolder(
  folder: { uri: string; name: string },
  driver: FolderStorageDriver = defaultDriver,
): void {
  try {
    const payload: PersistedWorkspaceFolder = {
      version: WORKSPACE_FOLDER_VERSION,
      uri: folder.uri.slice(0, MAX_URI_LENGTH),
      name: folder.name.slice(0, MAX_NAME_LENGTH),
    };
    driver.set(WORKSPACE_FOLDER_KEY, JSON.stringify(payload));
  } catch (error) {
    console.warn("Failed to save workspace folder", error);
  }
}

export function clearWorkspaceFolder(
  driver: FolderStorageDriver = defaultDriver,
): void {
  try {
    driver.remove(WORKSPACE_FOLDER_KEY);
  } catch (error) {
    console.warn("Failed to clear workspace folder", error);
  }
}

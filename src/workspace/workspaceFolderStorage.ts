import { createMMKV } from "react-native-mmkv";

export const WORKSPACE_FOLDER_VERSION = 1 as const;
export const WORKSPACE_FOLDER_KEY = "workspace.folder.v1";
export const WORKSPACE_FOLDERS_VERSION = 1 as const;
export const WORKSPACE_FOLDERS_KEY = "workspace.folders.v1";

const FOLDER_STORAGE_ID = "legacy-code-editor.workspace";
const MAX_URI_LENGTH = 4096;
const MAX_NAME_LENGTH = 255;
const MAX_FOLDERS = 64;

export interface PersistedWorkspaceFolder {
  version: typeof WORKSPACE_FOLDER_VERSION;
  uri: string;
  name: string;
}

export interface StoredWorkspaceFolder {
  uri: string;
  name: string;
}

export interface PersistedWorkspaceFolders {
  version: typeof WORKSPACE_FOLDERS_VERSION;
  folders: StoredWorkspaceFolder[];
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

function parseStoredFolder(value: unknown): StoredWorkspaceFolder | null {
  if (!isRecord(value)) return null;
  const uri = typeof value.uri === "string" ? value.uri.trim() : "";
  const name = typeof value.name === "string" ? value.name.trim() : "";
  if (!uri || !name) return null;

  return {
    uri: uri.slice(0, MAX_URI_LENGTH),
    name: name.slice(0, MAX_NAME_LENGTH),
  };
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

  const folder = parseStoredFolder(parsed);
  if (!folder) return null;

  return {
    version: WORKSPACE_FOLDER_VERSION,
    ...folder,
  };
}

export function parseWorkspaceFolders(
  raw: string | null,
): PersistedWorkspaceFolders | null {
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    !isRecord(parsed) ||
    parsed.version !== WORKSPACE_FOLDERS_VERSION ||
    !Array.isArray(parsed.folders) ||
    parsed.folders.length > MAX_FOLDERS
  ) {
    return null;
  }

  const folders: StoredWorkspaceFolder[] = [];
  const seen = new Set<string>();
  for (const candidate of parsed.folders) {
    const folder = parseStoredFolder(candidate);
    if (!folder) return null;
    if (seen.has(folder.uri)) continue;
    seen.add(folder.uri);
    folders.push(folder);
  }

  return {
    version: WORKSPACE_FOLDERS_VERSION,
    folders,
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

export function readWorkspaceFolders(
  driver: FolderStorageDriver = defaultDriver,
): StoredWorkspaceFolder[] {
  try {
    const rawFolders = driver.getString(WORKSPACE_FOLDERS_KEY);
    if (rawFolders !== undefined) {
      return parseWorkspaceFolders(rawFolders)?.folders ?? [];
    }

    const legacy = parseWorkspaceFolder(
      driver.getString(WORKSPACE_FOLDER_KEY) ?? null,
    );
    return legacy ? [{ uri: legacy.uri, name: legacy.name }] : [];
  } catch (error) {
    console.warn("Failed to read workspace folders", error);
    return [];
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

export function writeWorkspaceFolders(
  folders: StoredWorkspaceFolder[],
  driver: FolderStorageDriver = defaultDriver,
): void {
  try {
    const payload: PersistedWorkspaceFolders = {
      version: WORKSPACE_FOLDERS_VERSION,
      folders: folders.slice(0, MAX_FOLDERS).map((folder) => ({
        uri: folder.uri.slice(0, MAX_URI_LENGTH),
        name: folder.name.slice(0, MAX_NAME_LENGTH),
      })),
    };
    driver.set(WORKSPACE_FOLDERS_KEY, JSON.stringify(payload));
    driver.remove(WORKSPACE_FOLDER_KEY);
  } catch (error) {
    console.warn("Failed to save workspace folders", error);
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

export function clearWorkspaceFolders(
  driver: FolderStorageDriver = defaultDriver,
): void {
  try {
    driver.remove(WORKSPACE_FOLDERS_KEY);
    driver.remove(WORKSPACE_FOLDER_KEY);
  } catch (error) {
    console.warn("Failed to clear workspace folders", error);
  }
}

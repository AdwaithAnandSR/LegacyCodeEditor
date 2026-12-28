import { Directory } from "expo-file-system";

import { getErrorMessage } from "./fileService";

export interface WorkspaceFolder {
  uri: string;
  name: string;
}

export interface WorkspaceEntry {
  uri: string;
  name: string;
  isDirectory: boolean;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Derive a human-readable name from a file, folder, or Android SAF tree URI.
 *
 * Expo's `Directory.name` / `File.name` helpers operate on URL path segments,
 * which for SAF content URIs contain the encoded document id
 * (for example `primary%3AProject%2Fsrc`). This extracts the display segment
 * instead so tree rows show `src` rather than `primary:Project/src`.
 */
export function displayNameFromUri(uri: string): string {
  const withoutQuery = uri.replace(/[?#].*$/, "");
  const trimmed = withoutQuery.replace(/\/+$/, "");
  if (!trimmed) return "Folder";

  let candidate: string;
  if (trimmed.startsWith("content://")) {
    const documentMarker = "/document/";
    const treeMarker = "/tree/";
    const documentIndex = trimmed.lastIndexOf(documentMarker);
    const treeIndex = trimmed.lastIndexOf(treeMarker);

    if (documentIndex >= 0) {
      candidate = safeDecode(trimmed.slice(documentIndex + documentMarker.length));
    } else if (treeIndex >= 0) {
      candidate = safeDecode(trimmed.slice(treeIndex + treeMarker.length));
    } else {
      candidate = safeDecode(trimmed.slice(trimmed.lastIndexOf("/") + 1));
    }

    const lastSlash = candidate.lastIndexOf("/");
    if (lastSlash >= 0) {
      candidate = candidate.slice(lastSlash + 1);
    } else {
      const volumeSeparator = candidate.indexOf(":");
      if (volumeSeparator >= 0) {
        candidate = candidate.slice(volumeSeparator + 1);
      }
    }
  } else {
    candidate = safeDecode(trimmed.slice(trimmed.lastIndexOf("/") + 1));
  }

  const name = candidate.trim();
  return name.length > 0 ? name : "Folder";
}

export function sortWorkspaceEntries(entries: WorkspaceEntry[]): WorkspaceEntry[] {
  return [...entries].sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
  });
}

export function isDirectoryPickerCancellation(error: unknown): boolean {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : getErrorMessage(error, "");
  return /cancel/i.test(message);
}

export function isWorkspaceFolderAccessible(uri: string): boolean {
  try {
    return new Directory(uri).exists;
  } catch {
    return false;
  }
}

export async function pickWorkspaceFolder(): Promise<WorkspaceFolder | null> {
  let directory: Directory;
  try {
    directory = await Directory.pickDirectoryAsync();
  } catch (error) {
    if (isDirectoryPickerCancellation(error)) return null;
    throw new Error(
      `Could not open the folder picker: ${getErrorMessage(error, "unknown error")}`,
    );
  }

  const uri = directory.uri;
  return { uri, name: displayNameFromUri(uri) };
}

export async function listWorkspaceDirectory(
  directoryUri: string,
): Promise<WorkspaceEntry[]> {
  try {
    const directory = new Directory(directoryUri);
    const entries: WorkspaceEntry[] = directory.list().map((item) => ({
      uri: item.uri,
      name: displayNameFromUri(item.uri),
      isDirectory: item instanceof Directory,
    }));
    return sortWorkspaceEntries(entries);
  } catch (error) {
    throw new Error(`Could not read folder: ${getErrorMessage(error, "unknown error")}`);
  }
}

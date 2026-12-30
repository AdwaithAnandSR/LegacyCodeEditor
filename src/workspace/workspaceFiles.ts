import * as DocumentPicker from "expo-document-picker";
import { Directory, File, FileMode } from "expo-file-system";

import { getErrorMessage } from "./fileService";
import { sanitizeFileName } from "./languages";

export interface WorkspaceFolder {
  uri: string;
  name: string;
}

export interface WorkspaceEntry {
  uri: string;
  name: string;
  isDirectory: boolean;
}

export interface PickedWorkspaceFile {
  uri: string;
  name: string;
  mimeType?: string;
}

export interface WorkspaceMutationResult {
  uri: string;
  name: string;
  /** Maps every copied source URI (including nested children) to its new URI. */
  uriMap: Record<string, string>;
}

const COPY_CHUNK_SIZE = 256 * 1024;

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

/**
 * Checks whether a workspace URI is the given folder or a descendant of it.
 * SAF child document URIs can encode the parent path with `%2F` rather than `/`.
 */
export function isWorkspaceUriWithin(uri: string, parentUri: string): boolean {
  if (uri === parentUri) return true;
  const parent = parentUri.replace(/\/+$/, "");
  return (
    uri.startsWith(`${parent}/`) ||
    uri.startsWith(`${parent}%2F`) ||
    uri.startsWith(`${parent}%2f`)
  );
}

export function validateEntryName(rawName: string): string {
  const name = rawName.trim();
  if (!name) throw new Error("Name cannot be empty.");
  if (name === "." || name === "..") throw new Error("That name is not allowed.");
  if (/[\\/]/.test(name)) throw new Error("Names cannot contain slashes.");
  if (/[\u0000-\u001F\u007F]/.test(name)) {
    throw new Error("Name contains invalid characters.");
  }
  return name;
}

export function uniqueWorkspaceEntryName(
  existingNames: Iterable<string>,
  desiredName: string,
  isDirectory: boolean,
): string {
  const taken = new Set<string>();
  for (const name of existingNames) {
    taken.add(name.toLowerCase());
  }
  if (!taken.has(desiredName.toLowerCase())) return desiredName;

  let base = desiredName;
  let extension = "";
  if (!isDirectory) {
    const dot = desiredName.lastIndexOf(".");
    if (dot > 0) {
      base = desiredName.slice(0, dot);
      extension = desiredName.slice(dot);
    }
  }

  for (let index = 1; index < 10000; index += 1) {
    const candidate = `${base} (${index})${extension}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${base} (${Date.now()})${extension}`;
}

function sourceMimeType(uri: string, fallback?: string): string {
  try {
    const type = new File(uri).type;
    if (type && type.trim().length > 0) return type;
  } catch {
    // Fall through to the provider hint or a generic MIME type.
  }
  if (fallback && fallback.trim().length > 0) return fallback;
  return "*/*";
}

function safeClose(handle: { close: () => void } | null): void {
  if (!handle) return;
  try {
    handle.close();
  } catch {
    // Ignore close failures; the copy error (if any) is more useful.
  }
}

async function copyFileIntoDirectory(
  sourceUri: string,
  destinationDirectory: Directory,
  destinationName: string,
  fallbackMimeType?: string,
): Promise<string> {
  const destinationFile = destinationDirectory.createFile(
    destinationName,
    sourceMimeType(sourceUri, fallbackMimeType),
  );
  let sourceHandle: ReturnType<File["open"]> | null = null;
  let destinationHandle: ReturnType<File["open"]> | null = null;
  try {
    const sourceFile = new File(sourceUri);
    sourceHandle = sourceFile.open(FileMode.ReadOnly);
    destinationHandle = destinationFile.open(FileMode.Truncate);
    while (true) {
      const chunk = sourceHandle.readBytes(COPY_CHUNK_SIZE);
      if (!chunk || chunk.length === 0) break;
      destinationHandle.writeBytes(chunk);
    }
    return destinationFile.uri;
  } catch (error) {
    safeClose(sourceHandle);
    safeClose(destinationHandle);
    sourceHandle = null;
    destinationHandle = null;
    try {
      destinationFile.delete();
    } catch {
      // Best-effort cleanup of the partial file.
    }
    throw error;
  } finally {
    safeClose(sourceHandle);
    safeClose(destinationHandle);
  }
}

async function copyNode(
  source: { uri: string; name: string; isDirectory: boolean },
  destinationDirectory: Directory,
  destinationName: string,
  uriMap: Record<string, string>,
  fallbackMimeType?: string,
): Promise<string> {
  if (!source.isDirectory) {
    const newUri = await copyFileIntoDirectory(
      source.uri,
      destinationDirectory,
      destinationName,
      fallbackMimeType,
    );
    uriMap[source.uri] = newUri;
    return newUri;
  }

  const newDirectory = destinationDirectory.createDirectory(destinationName);
  uriMap[source.uri] = newDirectory.uri;
  try {
    const sourceDirectory = new Directory(source.uri);
    const children = sourceDirectory.list();
    for (const child of children) {
      const childName = displayNameFromUri(child.uri);
      const childIsDirectory = child instanceof Directory;
      await copyNode(
        { uri: child.uri, name: childName, isDirectory: childIsDirectory },
        newDirectory,
        childName,
        uriMap,
      );
    }
    return newDirectory.uri;
  } catch (error) {
    try {
      newDirectory.delete();
    } catch {
      // Best-effort cleanup of a partially copied directory.
    }
    throw error;
  }
}

function directoryChildNames(directory: Directory): string[] {
  return directory.list().map((item) => displayNameFromUri(item.uri));
}

function ensureNameAvailable(directory: Directory, name: string): void {
  const lower = name.toLowerCase();
  const conflict = directoryChildNames(directory).some(
    (existing) => existing.toLowerCase() === lower,
  );
  if (conflict) {
    throw new Error(`An item named "${name}" already exists in this folder.`);
  }
}

export async function copyWorkspaceEntry(
  source: { uri: string; name: string; isDirectory: boolean },
  destinationDirectoryUri: string,
  destinationName: string,
): Promise<WorkspaceMutationResult> {
  const name = validateEntryName(destinationName);
  try {
    const destinationDirectory = new Directory(destinationDirectoryUri);
    ensureNameAvailable(destinationDirectory, name);
    const uriMap: Record<string, string> = {};
    const uri = await copyNode(source, destinationDirectory, name, uriMap);
    return { uri, name: displayNameFromUri(uri), uriMap };
  } catch (error) {
    throw new Error(
      `Could not copy "${source.name}": ${getErrorMessage(error, "unknown error")}`,
    );
  }
}

async function deleteWorkspacePath(uri: string, isDirectory: boolean): Promise<void> {
  if (isDirectory) {
    new Directory(uri).delete();
  } else {
    new File(uri).delete();
  }
}

export async function deleteWorkspaceEntry(
  uri: string,
  isDirectory: boolean,
  label = "item",
): Promise<void> {
  try {
    await deleteWorkspacePath(uri, isDirectory);
  } catch (error) {
    throw new Error(
      `Could not delete ${label}: ${getErrorMessage(error, "unknown error")}`,
    );
  }
}

async function moveWorkspaceNode(
  source: { uri: string; name: string; isDirectory: boolean },
  destinationDirectoryUri: string,
  destinationName: string,
  failureVerb: string,
): Promise<WorkspaceMutationResult> {
  const name = validateEntryName(destinationName);
  let copied: WorkspaceMutationResult | null = null;
  try {
    const destinationDirectory = new Directory(destinationDirectoryUri);
    ensureNameAvailable(destinationDirectory, name);
    const uriMap: Record<string, string> = {};
    const uri = await copyNode(source, destinationDirectory, name, uriMap);
    copied = { uri, name: displayNameFromUri(uri), uriMap };
    await deleteWorkspacePath(source.uri, source.isDirectory);
    return copied;
  } catch (error) {
    if (copied) {
      try {
        await deleteWorkspacePath(copied.uri, source.isDirectory);
      } catch {
        // Best-effort rollback if removing the original failed.
      }
    }
    throw new Error(
      `Could not ${failureVerb} "${source.name}": ${getErrorMessage(error, "unknown error")}`,
    );
  }
}

export async function moveWorkspaceEntry(
  source: { uri: string; name: string; isDirectory: boolean },
  destinationDirectoryUri: string,
  destinationName: string,
): Promise<WorkspaceMutationResult> {
  return moveWorkspaceNode(
    source,
    destinationDirectoryUri,
    destinationName,
    "move",
  );
}

export async function renameWorkspaceEntry(
  source: { uri: string; name: string; isDirectory: boolean },
  parentDirectoryUri: string,
  newName: string,
): Promise<WorkspaceMutationResult> {
  return moveWorkspaceNode(source, parentDirectoryUri, newName, "rename");
}

export async function pickWorkspaceFiles(): Promise<PickedWorkspaceFile[]> {
  let result: DocumentPicker.DocumentPickerResult;
  try {
    result = await DocumentPicker.getDocumentAsync({
      type: "*/*",
      copyToCacheDirectory: false,
      multiple: true,
    });
  } catch (error) {
    throw new Error(
      `Could not open the file picker: ${getErrorMessage(error, "unknown error")}`,
    );
  }
  if (result.canceled) return [];
  return (result.assets ?? []).map((asset) => ({
    uri: asset.uri,
    name: sanitizeFileName(asset.name ?? displayNameFromUri(asset.uri), "file"),
    mimeType: asset.mimeType,
  }));
}

export async function insertWorkspaceFiles(
  destinationDirectoryUri: string,
  files: PickedWorkspaceFile[],
): Promise<WorkspaceMutationResult[]> {
  if (files.length === 0) return [];
  const created: WorkspaceMutationResult[] = [];
  try {
    const destinationDirectory = new Directory(destinationDirectoryUri);
    const existingNames = new Set(
      directoryChildNames(destinationDirectory).map((name) => name.toLowerCase()),
    );
    for (const file of files) {
      const name = uniqueWorkspaceEntryName(existingNames, file.name, false);
      const uri = await copyFileIntoDirectory(
        file.uri,
        destinationDirectory,
        name,
        file.mimeType,
      );
      const actualName = displayNameFromUri(uri);
      existingNames.add(actualName.toLowerCase());
      created.push({ uri, name: actualName, uriMap: { [file.uri]: uri } });
    }
    return created;
  } catch (error) {
    for (const item of created) {
      try {
        new File(item.uri).delete();
      } catch {
        // Best-effort cleanup of previously inserted files.
      }
    }
    throw new Error(
      `Could not insert files: ${getErrorMessage(error, "unknown error")}`,
    );
  }
}

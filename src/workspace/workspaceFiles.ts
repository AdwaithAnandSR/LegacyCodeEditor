import * as DocumentPicker from "expo-document-picker";
import { Directory, File, FileMode } from "expo-file-system";

import { getErrorMessage, writeTextToUri } from "./fileService";
import {
  detectLanguageFromFilename,
  mimeTypeForLanguage,
  sanitizeFileName,
} from "./languages";
import {
  displayNameFromUri,
  isDirectoryPickerCancellation,
} from "./pathUtils";

export {
  displayNameFromUri,
  isDirectoryPickerCancellation,
} from "./pathUtils";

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
const COPY_CHUNKS_PER_YIELD = 8;
const COPY_ENTRIES_PER_YIELD = 16;

/** Let the UI thread render progress and process input during large copies. */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

export function sortWorkspaceEntries(entries: WorkspaceEntry[]): WorkspaceEntry[] {
  return [...entries].sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
  });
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
    let copiedChunks = 0;
    while (true) {
      const chunk = await sourceHandle.readBytes(COPY_CHUNK_SIZE);
      if (!chunk || chunk.length === 0) break;
      await destinationHandle.writeBytes(chunk);
      copiedChunks += 1;
      if (copiedChunks % COPY_CHUNKS_PER_YIELD === 0) {
        await yieldToEventLoop();
      }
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
    let processedChildren = 0;
    for (const child of children) {
      const childName = displayNameFromUri(child.uri);
      const childIsDirectory = child instanceof Directory;
      await copyNode(
        { uri: child.uri, name: childName, isDirectory: childIsDirectory },
        newDirectory,
        childName,
        uriMap,
      );
      processedChildren += 1;
      if (processedChildren % COPY_ENTRIES_PER_YIELD === 0) {
        await yieldToEventLoop();
      }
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

export async function createWorkspaceFile(
  directoryUri: string,
  rawName: string,
): Promise<WorkspaceMutationResult> {
  const name = validateEntryName(rawName);
  try {
    const directory = new Directory(directoryUri);
    ensureNameAvailable(directory, name);
    const file = directory.createFile(
      name,
      mimeTypeForLanguage(detectLanguageFromFilename(name)),
    );
    await writeTextToUri(file.uri, "");
    return { uri: file.uri, name: displayNameFromUri(file.uri), uriMap: {} };
  } catch (error) {
    throw new Error(
      `Could not create "${name}": ${getErrorMessage(error, "unknown error")}`,
    );
  }
}

export async function createWorkspaceDirectory(
  directoryUri: string,
  rawName: string,
): Promise<WorkspaceMutationResult> {
  const name = validateEntryName(rawName);
  try {
    const directory = new Directory(directoryUri);
    ensureNameAvailable(directory, name);
    const created = directory.createDirectory(name);
    return {
      uri: created.uri,
      name: displayNameFromUri(created.uri),
      uriMap: {},
    };
  } catch (error) {
    throw new Error(
      `Could not create folder "${name}": ${getErrorMessage(error, "unknown error")}`,
    );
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

interface WorkspaceTreeEntry {
  uri: string;
  segments: string[];
  isDirectory: boolean;
}

function snapshotWorkspaceDirectory(
  directoryUri: string,
  parentSegments: string[] = [],
): WorkspaceTreeEntry[] {
  const entries: WorkspaceTreeEntry[] = [];
  const directory = new Directory(directoryUri);
  for (const child of directory.list()) {
    const childName = displayNameFromUri(child.uri);
    const segments = [...parentSegments, childName];
    const isDirectory = child instanceof Directory;
    entries.push({ uri: child.uri, segments, isDirectory });
    if (isDirectory) {
      entries.push(...snapshotWorkspaceDirectory(child.uri, segments));
    }
  }
  return entries;
}

/**
 * Use Expo's native move implementation for local files. It performs an atomic
 * rename on the same filesystem and handles cross-filesystem fallback without
 * copying through JS memory.
 */
async function tryNativeWorkspaceMove(
  source: { uri: string; name: string; isDirectory: boolean },
  destinationDirectory: Directory,
  destinationName: string,
): Promise<WorkspaceMutationResult | null> {
  if (
    !source.uri.startsWith("file://") ||
    !destinationDirectory.uri.startsWith("file://")
  ) {
    return null;
  }

  const sourcePath = source.isDirectory
    ? new Directory(source.uri)
    : new File(source.uri);
  if (typeof sourcePath.move !== "function") return null;
  const destinationPath = source.isDirectory
    ? new Directory(destinationDirectory, destinationName)
    : new File(destinationDirectory, destinationName);
  const children = source.isDirectory
    ? snapshotWorkspaceDirectory(source.uri)
    : [];

  await sourcePath.move(destinationPath);

  const newUri =
    sourcePath.uri && sourcePath.uri !== source.uri
      ? sourcePath.uri
      : destinationPath.uri;
  const uriMap: Record<string, string> = { [source.uri]: newUri };
  for (const child of children) {
    uriMap[child.uri] = child.isDirectory
      ? new Directory(newUri, ...child.segments).uri
      : new File(newUri, ...child.segments).uri;
  }
  return { uri: newUri, name: displayNameFromUri(newUri), uriMap };
}

async function moveWorkspaceNode(
  source: { uri: string; name: string; isDirectory: boolean },
  destinationDirectoryUri: string,
  destinationName: string,
  failureVerb: string,
): Promise<WorkspaceMutationResult> {
  const name = validateEntryName(destinationName);
  try {
    const destinationDirectory = new Directory(destinationDirectoryUri);
    ensureNameAvailable(destinationDirectory, name);

    const nativeMove = await tryNativeWorkspaceMove(
      source,
      destinationDirectory,
      name,
    );
    if (nativeMove) return nativeMove;

    const uriMap: Record<string, string> = {};
    const uri = await copyNode(source, destinationDirectory, name, uriMap);
    const copied = { uri, name: displayNameFromUri(uri), uriMap };
    // copyNode cleans up its own partial output on failure. Once the copy is
    // complete, keep it even if deleting the source fails midway: the copy may
    // be the only intact version of the data left.
    await deleteWorkspacePath(source.uri, source.isDirectory);
    return copied;
  } catch (error) {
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
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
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
      if ((index + 1) % COPY_ENTRIES_PER_YIELD === 0) {
        await yieldToEventLoop();
      }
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

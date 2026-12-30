import { Directory, File, Paths } from "expo-file-system";

import { writeTextFileAsync } from "./textFileWriter";

const RECOVERY_DIRECTORY_NAME = "recovery-drafts";
const DRAFT_EXTENSION = ".txt";

function recoveryDirectory(): Directory {
  return new Directory(Paths.document, RECOVERY_DIRECTORY_NAME);
}

function draftFile(id: string, createDirectory: boolean): File {
  const directory = recoveryDirectory();
  if (createDirectory && !directory.exists) {
    directory.create({ intermediates: true, idempotent: true });
  }
  return new File(directory, `${id}${DRAFT_EXTENSION}`);
}

/** Persist a recovery draft asynchronously so large documents do not block the UI thread. */
export async function writeRecoveryDraft(id: string, content: string): Promise<void> {
  const file = draftFile(id, true);
  await writeTextFileAsync(file.uri, content);
}

export async function readRecoveryDraft(id: string): Promise<string | null> {
  const file = draftFile(id, false);
  if (!file.exists) return null;
  return file.text();
}

export function removeRecoveryDraft(id: string): void {
  try {
    const file = draftFile(id, false);
    if (file.exists) file.delete();
  } catch (error) {
    console.warn(`Failed to remove recovery draft for "${id}"`, error);
  }
}

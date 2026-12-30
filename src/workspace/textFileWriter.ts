import { File, FileMode } from "expo-file-system";
import { writeAsStringAsync } from "expo-file-system/legacy";

/**
 * Some Android providers keep stale trailing bytes when a SAF document is
 * reopened in "w" mode. Open with truncate mode first (metadata-only work),
 * then let Expo's async writer encode and stream the text off the JS thread.
 */
async function truncateContentUri(uri: string): Promise<void> {
  if (!uri.startsWith("content://")) return;
  const handle = new File(uri).open(FileMode.Truncate);
  try {
    // Opening in truncate mode empties the document.
  } finally {
    handle.close();
  }
}

/** Write a full UTF-8 text document without blocking the JS thread on encoding. */
export async function writeTextFileAsync(uri: string, content: string): Promise<void> {
  await truncateContentUri(uri);
  await writeAsStringAsync(uri, content, { encoding: "utf8" });
}

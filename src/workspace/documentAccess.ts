import { Platform } from "react-native";

import DocumentAccessModule, {
  type UriPermissionResult,
} from "../../modules/document-access";

export type DocumentUriAccess = UriPermissionResult;

function isAndroidContentUri(uri: string): boolean {
  return Platform.OS === "android" && uri.startsWith("content://");
}

function normalizeAccess(result: UriPermissionResult): DocumentUriAccess {
  return {
    canRead: result.canRead === true,
    canWrite: result.canWrite === true,
  };
}

/**
 * Persist the temporary read/write grant returned by Android's document picker so
 * the app can reopen the same `content://` document across restarts.
 */
export function persistDocumentUriAccess(uri: string): DocumentUriAccess | null {
  if (!isAndroidContentUri(uri) || !DocumentAccessModule) return null;
  try {
    return normalizeAccess(DocumentAccessModule.persistUriPermission(uri));
  } catch (error) {
    console.warn("Could not persist document access:", error);
    return null;
  }
}

export function getDocumentUriAccess(uri: string): DocumentUriAccess | null {
  if (!isAndroidContentUri(uri) || !DocumentAccessModule) return null;
  try {
    return normalizeAccess(DocumentAccessModule.getUriAccess(uri));
  } catch (error) {
    console.warn("Could not check document access:", error);
    return null;
  }
}

export function releaseDocumentUriAccess(uri: string): void {
  if (!isAndroidContentUri(uri) || !DocumentAccessModule) return;
  try {
    DocumentAccessModule.releaseUriPermission(uri);
  } catch (error) {
    console.warn("Could not release document access:", error);
  }
}

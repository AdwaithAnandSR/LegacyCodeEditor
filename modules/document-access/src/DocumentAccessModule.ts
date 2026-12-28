import { NativeModule, requireOptionalNativeModule } from "expo";

import type { UriPermissionResult } from "./DocumentAccess.types";

declare class DocumentAccessModule extends NativeModule<{}> {
  persistUriPermission(uri: string): UriPermissionResult;
  getUriAccess(uri: string): UriPermissionResult;
  releaseUriPermission(uri: string): void;
}

export type { UriPermissionResult };

export default requireOptionalNativeModule<DocumentAccessModule>("DocumentAccess");

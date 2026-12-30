import { Platform } from "react-native";

import DocumentAccessModule from "../../../modules/document-access";
import {
  getDocumentUriAccess,
  persistDocumentUriAccess,
  releaseDocumentUriAccess,
  resolveDocumentCanWrite,
} from "../documentAccess";

jest.mock("../../../modules/document-access", () => ({
  __esModule: true,
  default: {
    persistUriPermission: jest.fn(),
    getUriAccess: jest.fn(),
    releaseUriPermission: jest.fn(),
  },
}));

const mockNative = DocumentAccessModule as jest.Mocked<NonNullable<typeof DocumentAccessModule>>;
const originalOS = Platform.OS;

beforeEach(() => {
  jest.clearAllMocks();
  (Platform as { OS: string }).OS = "android";
});

afterAll(() => {
  (Platform as { OS: string }).OS = originalOS;
});

describe("Android document access", () => {
  test("persists content URI access and reports read-only grants", () => {
    mockNative.persistUriPermission.mockReturnValueOnce({ canRead: true, canWrite: false });

    expect(persistDocumentUriAccess("content://provider/doc/1")).toEqual({
      canRead: true,
      canWrite: false,
    });
    expect(mockNative.persistUriPermission).toHaveBeenCalledWith("content://provider/doc/1");
  });

  test("ignores non-content URIs and non-Android platforms", () => {
    expect(persistDocumentUriAccess("file:///notes.ts")).toBeNull();
    (Platform as { OS: string }).OS = "ios";
    expect(persistDocumentUriAccess("content://provider/doc/1")).toBeNull();
    expect(mockNative.persistUriPermission).not.toHaveBeenCalled();
  });

  test("does not default unknown content-provider access to writable", () => {
    expect(resolveDocumentCanWrite("content://provider/doc/1", null)).toBe(false);
    expect(
      resolveDocumentCanWrite("content://provider/doc/1", {
        canRead: true,
        canWrite: false,
      }),
    ).toBe(false);
    expect(
      resolveDocumentCanWrite("content://provider/doc/1", {
        canRead: true,
        canWrite: true,
      }),
    ).toBe(true);
    expect(resolveDocumentCanWrite("file:///notes.ts", null)).toBe(true);
  });

  test("checks and releases access without throwing on native failures", () => {
    mockNative.getUriAccess.mockReturnValueOnce({ canRead: true, canWrite: true });
    expect(getDocumentUriAccess("content://provider/doc/1")).toEqual({
      canRead: true,
      canWrite: true,
    });

    releaseDocumentUriAccess("content://provider/doc/1");
    expect(mockNative.releaseUriPermission).toHaveBeenCalledWith("content://provider/doc/1");

    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    mockNative.persistUriPermission.mockImplementationOnce(() => {
      throw new Error("native failure");
    });
    expect(persistDocumentUriAccess("content://provider/doc/2")).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

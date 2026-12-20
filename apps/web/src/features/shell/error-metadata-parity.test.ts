import { describe, expect, it } from "bun:test";
import {
  ERROR_HTTP_STATUS,
  ERROR_METADATA,
  INKADE_ERROR_CATEGORIES,
  type InkadeErrorCode,
  type InkadeErrorMetadata,
} from "@inkade/core";
import {
  ERROR_CODE_KEY_MAP,
  isUnknownWriteOutcomeLike,
  resolveUserFacingError,
  UI_ERROR_CATEGORIES,
  UI_ERROR_CODE_METADATA,
  type UiErrorMetadata,
} from "@inkade/ui";

describe("@inkade/ui error metadata 1:1 parity with @inkade/core", () => {
  it("matches all 6 canonical categories and all 14 InkadeErrorCode metadata entries exactly", () => {
    expect([...UI_ERROR_CATEGORIES]).toEqual([...INKADE_ERROR_CATEGORIES.values]);

    const coreCodes = (Object.keys(ERROR_METADATA) as InkadeErrorCode[]).sort();
    const uiCodes = Object.keys(UI_ERROR_CODE_METADATA).sort();
    expect(uiCodes).toEqual(coreCodes);

    for (const code of coreCodes) {
      const coreMeta: InkadeErrorMetadata = ERROR_METADATA[code];
      const uiMeta: UiErrorMetadata = UI_ERROR_CODE_METADATA[code];
      expect(uiMeta).toEqual({
        category: coreMeta.category,
        httpStatus: coreMeta.httpStatus,
        retryable: coreMeta.retryable,
        permanentSyncRejection: coreMeta.permanentSyncRejection,
        outcomeMayBeUnknown: coreMeta.outcomeMayBeUnknown,
      });
      const expectedHttpStatus: number = ERROR_HTTP_STATUS[code];
      expect(uiMeta.httpStatus).toBe(expectedHttpStatus);
      expect(Object.hasOwn(ERROR_CODE_KEY_MAP, code)).toBe(true);

      const resolvedRead = resolveUserFacingError({ code, message: "internal detail" });
      expect(resolvedRead.code).toBe(code);
      expect(resolvedRead.category).toBe(coreMeta.category);
      expect(resolvedRead.isUnknownWriteOutcome).toBe(false);
      if (coreMeta.outcomeMayBeUnknown) {
        expect(resolvedRead.allowBlindRetry).toBe(true);
      }

      const resolvedWrite = resolveUserFacingError(
        { code, message: "internal detail" },
        { isWriteOperation: true },
      );
      expect(resolvedWrite.isUnknownWriteOutcome).toBe(coreMeta.outcomeMayBeUnknown);
      if (coreMeta.outcomeMayBeUnknown) {
        expect(resolvedWrite.allowBlindRetry).toBe(false);
      }
    }

    expect(isUnknownWriteOutcomeLike({ code: "INTERNAL_ERROR" })).toBe(true);
    expect(isUnknownWriteOutcomeLike({ status: 504 })).toBe(true);
    expect(isUnknownWriteOutcomeLike({ name: "TimeoutError", message: "timed out" })).toBe(true);
    expect(isUnknownWriteOutcomeLike({ code: "FORBIDDEN" })).toBe(false);
    expect(isUnknownWriteOutcomeLike({ code: "VALIDATION_ERROR" })).toBe(false);
  });
});

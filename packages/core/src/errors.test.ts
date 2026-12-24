import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  ERROR_HTTP_STATUS,
  ERROR_METADATA,
  getErrorCategory,
  getInkadeErrorMetadata,
  INKADE_ERROR_CATEGORIES,
  InkadeError,
  isHiddenResourceNotFoundError,
  isPermanentRejectionErrorCode,
  isRetryableErrorCode,
  resolveInkadeErrorCodeFromHttpStatus,
  type InkadeErrorCode,
} from "./errors.ts";
import {
  isPermanentSyncRejectionCode,
  SYNC_ONLY_ERROR_METADATA,
  SYNC_PERMANENT_REJECTION_ERROR_CODES,
  SYNC_PUSH_ERROR_CODES,
  SYNC_PUSH_ERROR_METADATA,
  type SyncPushErrorCode,
} from "./sync/protocol.ts";

// Keep SyncPushErrorCode imported as a type check anchor without redundant runtime assertions.
const _assertSampleSyncCode: SyncPushErrorCode = "BLOB_NOT_FOUND";
void _assertSampleSyncCode;

const ALL_ERROR_CODES = Object.keys(ERROR_METADATA) as InkadeErrorCode[];

describe("core error metadata single source of truth", () => {
  test("covers all 15 InkadeErrorCode entries and preserves the 6-value I3 category union", () => {
    expect(INKADE_ERROR_CATEGORIES.values).toEqual([
      "retryable",
      "permanent",
      "protocol",
      "auth",
      "conflict",
      "not_found",
    ]);
    expect(ALL_ERROR_CODES).toHaveLength(15);
    expect(Object.keys(ERROR_HTTP_STATUS).sort()).toEqual([...ALL_ERROR_CODES].sort());

    for (const code of ALL_ERROR_CODES) {
      const meta = getInkadeErrorMetadata(code);
      expect(meta).toEqual(ERROR_METADATA[code]);
      expect(ERROR_HTTP_STATUS[code]).toBe(meta.httpStatus);
      expect(getErrorCategory(code)).toBe(meta.category);
      expect(isRetryableErrorCode(code)).toBe(meta.retryable);
      expect(isPermanentRejectionErrorCode(code)).toBe(meta.permanentSyncRejection);
      expect(INKADE_ERROR_CATEGORIES.values).toContain(meta.category);
    }

    expect(ERROR_METADATA.PAYLOAD_TOO_LARGE.httpStatus).toBe(413);
    expect(ERROR_METADATA.PAYLOAD_TOO_LARGE.category).toBe("permanent");
    expect(ERROR_METADATA.PAYLOAD_TOO_LARGE.retryable).toBe(false);
    expect(ERROR_METADATA.PAYLOAD_TOO_LARGE.permanentSyncRejection).toBe(true);
    expect(ERROR_METADATA.PROTOCOL_VERSION_MISMATCH.httpStatus).toBe(400);
    expect(ERROR_METADATA.PROTOCOL_VERSION_MISMATCH.category).toBe("protocol");
    expect(ERROR_METADATA.HARD_DELETE_BLOCKED.httpStatus).toBe(403);
    expect(ERROR_METADATA.HARD_DELETE_BLOCKED.category).toBe("auth");
    expect(ERROR_METADATA.INTERNAL_ERROR.category).toBe("retryable");
    expect(ERROR_METADATA.INTERNAL_ERROR.outcomeMayBeUnknown).toBe(true);
    expect(ERROR_METADATA.RATE_LIMITED.retryable).toBe(true);
    expect(ERROR_METADATA.UNAUTHORIZED.permanentSyncRejection).toBe(true);
  });

  test("derives SYNC_PERMANENT_REJECTION_ERROR_CODES from ERROR_METADATA + SYNC_ONLY_ERROR_METADATA", () => {
    const syncKeys = Object.keys(SYNC_PUSH_ERROR_METADATA).sort();
    expect(syncKeys).toEqual([...SYNC_PUSH_ERROR_CODES.values].sort());
    expect(Object.keys(SYNC_ONLY_ERROR_METADATA).sort()).toEqual([
      "BLOB_NOT_FOUND",
      "GROUP_ABORTED",
    ]);

    for (const code of SYNC_PUSH_ERROR_CODES.values) {
      const meta = SYNC_PUSH_ERROR_METADATA[code];
      expect(SYNC_PERMANENT_REJECTION_ERROR_CODES.has(code)).toBe(meta.permanentSyncRejection);
      expect(isPermanentSyncRejectionCode(code)).toBe(meta.permanentSyncRejection);
    }

    // Preserves sync-core invariant: sibling abort inside an atomic group is not permanent.
    expect(SYNC_ONLY_ERROR_METADATA.GROUP_ABORTED.permanentSyncRejection).toBe(false);
    expect(isPermanentSyncRejectionCode("GROUP_ABORTED")).toBe(false);
    expect(isPermanentSyncRejectionCode("RATE_LIMITED")).toBe(false);
    expect(isPermanentSyncRejectionCode("INTERNAL_ERROR")).toBe(false);
    expect(isPermanentSyncRejectionCode("BLOB_NOT_FOUND")).toBe(true);
    expect(isPermanentSyncRejectionCode("PAYLOAD_TOO_LARGE")).toBe(true);
    expect(isPermanentSyncRejectionCode("UNKNOWN_CODE")).toBe(false);
  });

  test("isHiddenResourceNotFoundError masks hidden resources while exempting space", () => {
    expect(
      isHiddenResourceNotFoundError(
        new InkadeError("FORBIDDEN", "Resource not found", {
          hiddenResource: true,
          hiddenResourceType: "document",
        }),
      ),
    ).toBe(true);
    expect(
      isHiddenResourceNotFoundError(
        new InkadeError("FORBIDDEN", "Resource not found", {
          hiddenResource: true,
        }),
      ),
    ).toBe(true);
    expect(
      isHiddenResourceNotFoundError(
        new InkadeError("FORBIDDEN", "Resource not found", {
          hiddenResource: true,
          hiddenResourceType: "space",
        }),
      ),
    ).toBe(false);
    expect(
      isHiddenResourceNotFoundError(
        new InkadeError("FORBIDDEN", "No permission", { hiddenResource: false }),
      ),
    ).toBe(false);
    expect(
      isHiddenResourceNotFoundError(
        new InkadeError("NOT_FOUND", "Missing", { hiddenResource: true }),
      ),
    ).toBe(false);
    expect(isHiddenResourceNotFoundError(new Error("plain"))).toBe(false);
  });

  test("resolveInkadeErrorCodeFromHttpStatus maps known statuses and classifies unknown 4xx/5xx", () => {
    expect(resolveInkadeErrorCodeFromHttpStatus(400)).toBe("VALIDATION_ERROR");
    expect(resolveInkadeErrorCodeFromHttpStatus(401)).toBe("UNAUTHORIZED");
    expect(resolveInkadeErrorCodeFromHttpStatus(403)).toBe("FORBIDDEN");
    expect(resolveInkadeErrorCodeFromHttpStatus(404)).toBe("NOT_FOUND");
    expect(resolveInkadeErrorCodeFromHttpStatus(409)).toBe("CONFLICT");
    expect(resolveInkadeErrorCodeFromHttpStatus(413)).toBe("PAYLOAD_TOO_LARGE");
    expect(resolveInkadeErrorCodeFromHttpStatus(429)).toBe("RATE_LIMITED");
    expect(resolveInkadeErrorCodeFromHttpStatus(418)).toBe("VALIDATION_ERROR");
    expect(resolveInkadeErrorCodeFromHttpStatus(500)).toBe("INTERNAL_ERROR");
    expect(resolveInkadeErrorCodeFromHttpStatus(503)).toBe("INTERNAL_ERROR");
    expect(resolveInkadeErrorCodeFromHttpStatus(200)).toBe("INTERNAL_ERROR");
  });

  test("errors.ts, worker-safe.ts, clipper-lite.ts, and protocol-lite.ts stay zero-zod", async () => {
    const coreSrc = join(import.meta.dirname);
    const forbiddenMarkers = ["_zod", "$Zod", "zod/v4", "ZodError", "toJSONSchema"] as const;
    for (const file of ["errors.ts", "worker-safe.ts", "clipper-lite.ts", "protocol-lite.ts"]) {
      const built = await Bun.build({
        entrypoints: [join(coreSrc, file)],
        target: "bun",
      });
      expect(built.success).toBe(true);
      const output = await built.outputs[0]?.text();
      expect(output).toBeDefined();
      for (const marker of forbiddenMarkers) {
        expect(output).not.toContain(marker);
      }
    }
  });
});

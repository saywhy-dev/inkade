import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { initInkadeI18n, t } from "@inkade/i18n";
import {
  createInkadeNotifier,
  ERROR_CODE_KEY_MAP,
  isUnknownWriteOutcomeLike,
  presentUserFacingError,
  redactTechnicalDetail,
  resolveUserFacingError,
  UI_ERROR_CATEGORIES,
  UI_ERROR_CODE_METADATA,
  type ToastManagerLike,
} from "./notifier.ts";

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

function createFakeToastManager() {
  const added: Array<Parameters<ToastManagerLike["add"]>[0]> = [];
  const closed: string[] = [];
  let seq = 0;

  const manager: ToastManagerLike = {
    add: (opts) => {
      seq += 1;
      added.push(opts);
      return `toast_${seq}`;
    },
    close: (id) => {
      if (id) closed.push(id);
    },
  };

  return { manager, added, closed };
}

describe("createInkadeNotifier", () => {
  it("emits success, info, warning, and localized error toasts without leaking raw Error.message", () => {
    const { manager, added } = createFakeToastManager();
    const notifier = createInkadeNotifier(manager);

    notifier.success("Saved");
    notifier.info("Offline mode", "Queued locally");
    notifier.warning("Permission changed", "Read-only token");
    notifier.error("Upload failed", new Error("503 Service Unavailable"));
    notifier.error("Save failed", { code: "VERSION_CONFLICT", message: "raw sqlite SQLITE_BUSY internals" });
    notifier.error("Storage failed", new Error("RuntimeError: Aborted(/Users/secret/wa-sqlite.wasm failure)"));
    notifier.error("Controlled failure", "SQLite constraint failed: secret_table");
    notifier.error("Generic failure");

    expect(added[0]).toEqual({ title: "Saved", type: "success", timeout: 3000 });
    expect(added[1]).toEqual({
      title: "Offline mode",
      description: "Queued locally",
      type: "info",
      timeout: 4000,
    });
    expect(added[2]).toEqual({
      title: "Permission changed",
      description: "Read-only token",
      type: "warning",
      timeout: 6000,
    });
    expect(added[3]).toEqual({ title: "Upload failed", description: String(t("errors.internalError")), type: "error", timeout: 5000 });
    expect(added[3]?.description).not.toContain("503 Service Unavailable");
    expect(added[4]).toEqual({ title: "Save failed", description: String(t("errors.versionConflict")), type: "error", timeout: 5000 });
    expect(added[4]?.description).not.toContain("SQLITE_BUSY");
    expect(added[5]).toEqual({ title: "Storage failed", description: String(t("errors.storageInitFailed")), type: "error", timeout: 5000 });
    expect(added[5]?.description).not.toContain("/Users/secret");
    expect(added[6]).toEqual({ title: "Controlled failure", description: String(t("errors.unknown")), type: "error", timeout: 5000 });
    expect(added[6]?.description).not.toContain("SQLite constraint failed");
    expect(added[6]?.description).not.toContain("secret_table");
    expect(added[7]).toEqual({
      title: "Generic failure",
      type: "error",
      timeout: 5000,
    });
  });

  it("closes withAction toast before invoking onAction", () => {
    const { manager, added, closed } = createFakeToastManager();
    const notifier = createInkadeNotifier(manager);
    const events: string[] = [];

    const origClose = manager.close;
    manager.close = (id) => {
      origClose(id);
      events.push(`close:${id}`);
    };

    notifier.withAction({
      title: "Saved to Inbox",
      actionLabel: "Open",
      onAction: () => events.push("action"),
    });

    expect(added).toHaveLength(1);
    expect(added[0]?.type).toBe("success");
    expect(added[0]?.timeout).toBe(6000);
    expect(added[0]?.actionProps?.children).toBe("Open");

    added[0]?.actionProps?.onClick?.({} as never);
    expect(closed).toEqual(["toast_1"]);
    expect(events).toEqual(["close:toast_1", "action"]);
  });

  it("closes withUndo toast before executing onUndo and surfaces failure via error toast", async () => {
    const { manager, added, closed } = createFakeToastManager();
    const notifier = createInkadeNotifier(manager);
    const capturedClose: Array<() => void> = [];
    let undoRuns = 0;

    notifier.withUndo({
      title: "Moved document",
      undoLabel: "Revert",
      undoErrorTitle: "Could not revert",
      description: ({ close }) => {
        capturedClose.push(close);
        return "Open link";
      },
      onUndo: () => {
        undoRuns += 1;
        return Promise.reject(new Error("Network offline"));
      },
    });

    expect(added).toHaveLength(1);
    expect(added[0]?.type).toBe("info");
    expect(added[0]?.timeout).toBe(5000);
    expect(added[0]?.description).toBe("Open link");
    expect(added[0]?.actionProps?.children).toBe("Revert");

    expect(capturedClose).toHaveLength(1);
    capturedClose[0]?.();
    expect(closed).toEqual(["toast_1"]);

    added[0]?.actionProps?.onClick?.({} as never);
    await Promise.resolve();
    await Promise.resolve();
    expect(undoRuns).toBe(1);
    expect(closed).toEqual(["toast_1", "toast_1"]);
    expect(added[1]).toEqual({
      title: "Could not revert",
      description: String(t("errors.unknownWriteOutcome")),
      type: "error",
      timeout: 5000,
    });
    expect(added[1]?.description).not.toContain("Network offline");
  });

  it("falls back to localized pleaseRetry when withUndo rejection has no readable error message", async () => {
    const { manager, added } = createFakeToastManager();
    const notifier = createInkadeNotifier(manager);

    notifier.withUndo({
      title: "Archived item",
      undoErrorTitle: "Undo archive failed",
      onUndo: () => Promise.reject(new Error("   ")),
    });

    added[0]?.actionProps?.onClick?.({} as never);
    await Promise.resolve();
    await Promise.resolve();

    expect(added[1]).toEqual({
      title: "Undo archive failed",
      description: "Please try again",
      type: "error",
      timeout: 5000,
    });
  });

  it("maps error codes and status categories via @inkade/i18n without ever leaking raw error.message", () => {
    initInkadeI18n("en-US");
    const { manager, added } = createFakeToastManager();

    const mapped = presentUserFacingError(
      { code: "VERSION_CONFLICT", message: "raw sqlite SQLITE_BUSY internals" },
      { manager, title: "Save failed" },
    );
    expect(mapped.code).toBe("VERSION_CONFLICT");
    expect(mapped.description).not.toContain("SQLITE_BUSY");
    expect(mapped.description).toContain("newer version");
    expect(added[0]).toEqual({
      title: "Save failed",
      description: mapped.description,
      type: "error",
      timeout: 5000,
    });

    const wasmLeakAttempt = new Error("RuntimeError: Aborted(/Users/secret/wa-sqlite.wasm failure)");
    const wasmResolved = resolveUserFacingError(wasmLeakAttempt);
    expect(wasmResolved.code).toBe("WASM_INIT_FAILED");
    expect(wasmResolved.description).not.toContain("Aborted");
    expect(wasmResolved.description).not.toContain("/Users/secret");

    const unknownLeak = new Error("INTERNAL_DB_SECRET_CONSTRAINT_FAIL_XYZ");
    const unknownResolved = presentUserFacingError(unknownLeak, { manager });
    expect(unknownResolved.code).toBe("UNKNOWN");
    expect(unknownResolved.description).not.toContain("INTERNAL_DB_SECRET_CONSTRAINT_FAIL_XYZ");
    expect(unknownResolved.title).toBe("Could not complete request");

    initInkadeI18n("zh-CN");
    const zhAuth = resolveUserFacingError({ status: 403, message: "Forbidden by ACL table 42" });
    expect(zhAuth.code).toBe("FORBIDDEN");
    expect(zhAuth.description).toBe("你没有执行此操作的权限。");
    expect(zhAuth.description).not.toContain("ACL table 42");
    expect(resolveUserFacingError({ code: "PROTOCOL_VERSION_MISMATCH" }).description).toContain("兼容");
    expect(resolveUserFacingError({ name: "NoModificationAllowedError" }).code).toBe("STORAGE_LOCKED");
    expect(resolveUserFacingError({ name: "AbortError" }).code).toBe("TIMEOUT");
    expect(resolveUserFacingError(new TypeError("Failed to fetch")).code).toBe("NETWORK_ERROR");

    // Prototype-chain keys must never match ERROR_CODE_KEY_MAP or throw/leak [object Object].
    for (const protoKey of ["toString", "valueOf", "hasOwnProperty", "__proto__", "constructor"]) {
      const resolved = resolveUserFacingError({ code: protoKey, message: "internal detail" });
      expect(resolved.code).toBe("UNKNOWN");
      expect(resolved.description).not.toContain("[object");
      expect(resolved.description).not.toContain("internal detail");
    }
  });

  it("humanizes plain string errors and sync dead-letter/protocol codes in both zh-CN and en-US with redacted technicalDetail", () => {
    const plainStringCases: ReadonlyArray<readonly [string, string]> = [
      ["signal timed out", "TIMEOUT"],
      ["Failed to fetch", "NETWORK_ERROR"],
      ["401 Unauthorized", "UNAUTHORIZED"],
      ["403 Forbidden", "FORBIDDEN"],
      ["429 Rate limit", "RATE_LIMITED"],
      ["500 Internal Server Error", "INTERNAL_ERROR"],
    ];

    const syncCodeCases: ReadonlyArray<readonly [string, string]> = [
      ["PROTOCOL_VERSION_MISMATCH", "PROTOCOL_VERSION_MISMATCH"],
      ["VERSION_CONFLICT", "VERSION_CONFLICT"],
      ["SCOPE_DENIED", "SCOPE_DENIED"],
      ["STORAGE_LOCKED", "STORAGE_LOCKED"],
      ["PAYLOAD_TOO_LARGE", "PAYLOAD_TOO_LARGE"],
      ["SYNC_TIMEOUT", "SYNC_TIMEOUT"],
      ["legacy_outbox_mutations", "PROTOCOL_VERSION_MISMATCH"],
    ];

    for (const locale of ["zh-CN", "en-US"] as const) {
      initInkadeI18n(locale);
      for (const [raw, expectedCode] of [...plainStringCases, ...syncCodeCases]) {
        const resolved = resolveUserFacingError(raw);
        expect(resolved.code).toBe(expectedCode);
        expect(resolved.description.trim().length).toBeGreaterThan(0);
        expect(resolved.description).not.toContain(raw);
        if (locale === "zh-CN") {
          expect(resolved.description).toMatch(/[\u4e00-\u9fff]/);
        }
        expect(resolved.technicalDetail).toBe(raw);
      }
    }

    initInkadeI18n("zh-CN");
    const secretErr = new Error(
      "401 Unauthorized Bearer secret_abc123 ink_token_secret_xyz ?token=mysecret",
    );
    const redacted = resolveUserFacingError(secretErr);
    expect(redacted.code).toBe("UNAUTHORIZED");
    expect(redacted.description).toBe("登录状态已失效，请重新登录后再试。");
    expect(redacted.technicalDetail).toContain("Bearer [REDACTED]");
    expect(redacted.technicalDetail).toContain("[REDACTED_TOKEN]");
    expect(redacted.technicalDetail).toContain("?token=[REDACTED]");
    expect(redacted.technicalDetail).not.toContain("secret_abc123");
    expect(redacted.technicalDetail).not.toContain("ink_token_secret_xyz");
    expect(redacted.technicalDetail).not.toContain("mysecret");

    const { manager, added } = createFakeToastManager();
    const notifier = createInkadeNotifier(manager);
    notifier.error("同步失败", "signal timed out");
    expect(added[0]?.description).toBe(String(t("errors.timeout")));
    expect(added[0]?.description).not.toContain("signal timed out");

    // presentUserFacingError emits localized copy verbatim instead of reclassifying it as UNKNOWN.
    presentUserFacingError({ code: "FORBIDDEN", message: "ACL secret" }, { manager, title: "拒绝" });
    expect(added[1]?.description).toBe("你没有执行此操作的权限。");
    expect(added[1]?.description).not.toContain("ACL secret");

    // Passing { notifier } created by createInkadeNotifier preserves localized copy in both locales
    // while direct notifier.error(title, rawString) remains fail-closed.
    for (const [locale, expected] of [
      ["en-US", "You do not have permission to perform this action."],
      ["zh-CN", "你没有执行此操作的权限。"],
    ] as const) {
      initInkadeI18n(locale);
      const localToast = createFakeToastManager();
      const localNotifier = createInkadeNotifier(localToast.manager);
      presentUserFacingError(
        { code: "FORBIDDEN", message: "ACL secret" },
        { notifier: localNotifier, title: "Denied" },
      );
      expect(localToast.added[0]?.description).toBe(expected);
      expect(localToast.added[0]?.description).not.toBe(String(t("errors.unknown")));

      localNotifier.error("Raw", "SQLite constraint failed: leak");
      expect(localToast.added[1]?.description).toBe(String(t("errors.unknown")));
      expect(localToast.added[1]?.description).not.toContain("SQLite");

      // Migrated pre-localized caller path emits exact fallbackDescription without double-classifying.
      const preLocalizedDesc = String(t("document.conflictToastDesc"));
      presentUserFacingError(undefined, {
        notifier: localNotifier,
        title: String(t("document.conflictToastTitle")),
        fallbackDescription: preLocalizedDesc,
      });
      expect(localToast.added[2]?.description).toBe(preLocalizedDesc);
      expect(localToast.added[2]?.description).not.toBe(String(t("errors.unknown")));
    }
  });

  it("keeps ERROR_CODE_KEY_MAP and status classification aligned with canonical core InkadeErrorCode values", () => {
    // @inkade/ui cannot import @inkade/core (boundaries/dependencies); keep all 15 canonical codes locked.
    const coreCodes = [
      "UNAUTHORIZED",
      "SESSION_EXPIRED",
      "TOKEN_REVOKED",
      "FORBIDDEN",
      "NOT_FOUND",
      "VALIDATION_ERROR",
      "PAYLOAD_TOO_LARGE",
      "CONFLICT",
      "VERSION_CONFLICT",
      "INVALID_PARENT_CYCLE",
      "SECTION_NOT_FOUND",
      "HARD_DELETE_BLOCKED",
      "RATE_LIMITED",
      "PROTOCOL_VERSION_MISMATCH",
      "INTERNAL_ERROR",
    ] as const;
    for (const code of coreCodes) {
      expect(Object.hasOwn(ERROR_CODE_KEY_MAP, code)).toBe(true);
      const resolved = resolveUserFacingError({ code, message: "internal detail" });
      expect(resolved.code).toBe(code);
      expect(resolved.description).not.toContain("internal detail");
    }
    expect(resolveUserFacingError({ status: 422, message: "cycle" }).code).toBe("INVALID_PARENT_CYCLE");
    expect(resolveUserFacingError({ status: 413, message: "too large" }).code).toBe("PAYLOAD_TOO_LARGE");
    expect(resolveUserFacingError({ code: "PAYLOAD_TOO_LARGE", message: "too large" })).toMatchObject({
      code: "PAYLOAD_TOO_LARGE",
      category: "permanent",
      description: String(t("common.errorPayloadTooLarge")),
    });
    expect(resolveUserFacingError({ status: 403, message: "denied" }).code).toBe("FORBIDDEN");
    expect([...UI_ERROR_CATEGORIES]).toEqual([
      "retryable",
      "permanent",
      "protocol",
      "auth",
      "conflict",
      "not_found",
    ]);
    expect(Object.keys(UI_ERROR_CODE_METADATA).sort()).toEqual([...coreCodes].sort());
  });

  it("redacts SQL/SQLite errors, absolute paths, stack frames, caps at 800 chars, and flags unknown write outcomes", () => {
    const raw =
      "SQLITE_BUSY: UNIQUE constraint failed CANARY_SQLITE_SECRET Bearer tok_canary ink_live_abcdef123456 /Users/secret/db.sqlite C:\\Users\\secret\\db.sqlite\n    at saveDoc (/Users/secret/app.ts:12:34)";
    const redacted = redactTechnicalDetail(raw);
    expect(redacted).not.toContain("CANARY_SQLITE_SECRET");
    expect(redacted).not.toContain("tok_canary");
    expect(redacted).not.toContain("ink_live_abcdef123456");
    expect(redacted).not.toContain("/Users/secret");
    expect(redacted).not.toContain("C:\\Users\\secret");
    expect(redacted).toContain("[SQL]");
    expect(redacted).toContain("Bearer [REDACTED]");
    expect(redacted).toContain("[REDACTED_TOKEN]");
    expect(redacted).toContain("[PATH]");
    expect(redacted).toContain("[STACK_FRAME]");

    expect(redactTechnicalDetail("SELECT secret FROM api_tokens WHERE id = 1")).toBe("[SQL]");
    expect(redactTechnicalDetail("a".repeat(1200)).length).toBeLessThanOrEqual(801);

    const timeoutErr = Object.assign(new Error("timed out"), { name: "TimeoutError" });
    expect(isUnknownWriteOutcomeLike(timeoutErr)).toBe(true);
    expect(isUnknownWriteOutcomeLike({ status: 504 })).toBe(true);
    expect(isUnknownWriteOutcomeLike({ code: "INTERNAL_ERROR" })).toBe(true);
    expect(isUnknownWriteOutcomeLike({ code: "RATE_LIMITED" })).toBe(false);

    initInkadeI18n("en-US");
    const contrastCases = [
      { err: timeoutErr, readKey: "errors.timeout" },
      { err: { status: 504, message: "Gateway Timeout" }, readKey: "errors.timeout" },
      { err: { code: "INTERNAL_ERROR", message: "boom" }, readKey: "errors.internalError" },
      { err: new TypeError("Failed to fetch"), readKey: "errors.networkError" },
    ] as const;
    for (const { err, readKey } of contrastCases) {
      const readDefault = resolveUserFacingError(err);
      expect(readDefault.isUnknownWriteOutcome).toBe(false);
      expect(readDefault.allowBlindRetry).toBe(true);
      expect(readDefault.description).toBe(String(t(readKey)));
      expect(readDefault.description).not.toBe(String(t("errors.unknownWriteOutcome")));

      const readExplicit = resolveUserFacingError(err, { isWriteOperation: false });
      expect(readExplicit.isUnknownWriteOutcome).toBe(false);
      expect(readExplicit.allowBlindRetry).toBe(true);
      expect(readExplicit.description).toBe(String(t(readKey)));

      const writeExplicit = resolveUserFacingError(err, { isWriteOperation: true });
      expect(writeExplicit.isUnknownWriteOutcome).toBe(true);
      expect(writeExplicit.allowBlindRetry).toBe(false);
      expect(writeExplicit.description).toBe(String(t("errors.unknownWriteOutcome")));
      expect(writeExplicit.userMessage).toBe(String(t("errors.unknownWriteOutcome")));
    }

    const { manager: writeManager, added: writeAdded } = createFakeToastManager();
    presentUserFacingError(timeoutErr, { manager: writeManager, isWriteOperation: true });
    expect(writeAdded[0]?.description).toBe(String(t("errors.unknownWriteOutcome")));

    const resolvedRateLimited = resolveUserFacingError({ code: "RATE_LIMITED" });
    expect(resolvedRateLimited.isUnknownWriteOutcome).toBe(false);
    expect(resolvedRateLimited.allowBlindRetry).toBe(true);
  });
});

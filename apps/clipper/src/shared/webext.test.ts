import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { initInkadeI18n, t } from "@inkade/i18n/clipper";
import { initInkadeI18n as initUiI18n, t as uiT } from "@inkade/i18n";
import { createTemplateEditorSchema } from "../ui/templates/template-utils.ts";
import { formatLocalizedClipperError } from "./error-format.ts";
import {
  formatErrorMessage,
  formatRedactedDiagnostic,
  hasHostOriginPermission,
  originPatternForUrl,
  redactClipperDetail,
  requestHostOriginPermission,
} from "./webext.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";

const CANARY = "CANARY_SQLITE_SECRET";
const RAW_ERROR = `SQLITE_BUSY: UNIQUE constraint failed ${CANARY} Bearer tok_canary /Users/secret/db.sqlite\n    at fn (/Users/secret/app.ts:12:34)`;

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("@inkade/clipper webext error formatting & redaction", () => {
  test("never leaks raw Error.message, SQL, paths, tokens, or hardcoded English", () => {
    const formatted = formatErrorMessage(new Error(RAW_ERROR));
    expect(formatted).not.toContain(CANARY);
    expect(formatted).not.toContain("tok_canary");
    expect(formatted).not.toContain("/Users/secret");
    expect(formatted).not.toContain("SQLITE_BUSY");
    expect(formatted).not.toBe("Unknown error");

    const withFallback = formatErrorMessage(new Error(RAW_ERROR), "SAFE_FALLBACK");
    expect(withFallback).toBe("SAFE_FALLBACK");

    const timeoutMsg = formatErrorMessage({ status: 504, message: RAW_ERROR });
    expect(timeoutMsg).toBe("TIMEOUT");
    expect(timeoutMsg).not.toContain(CANARY);
    expect(timeoutMsg).not.toContain("tok_canary");
    expect(timeoutMsg).not.toContain("/Users/secret");

    expect(formatLocalizedClipperError({ status: 504, message: RAW_ERROR })).toBe(
      String(t("clipper.errorTimeout")),
    );
    expect(
      formatLocalizedClipperError({ status: 504, message: RAW_ERROR }, { isWriteOperation: true }),
    ).toBe(String(t("clipper.errorUnknownWriteOutcome")));
    expect(
      formatLocalizedClipperError({ status: 504, message: RAW_ERROR }, { isWriteOperation: false }),
    ).toBe(String(t("clipper.errorTimeout")));
    expect(
      formatLocalizedClipperError(new TypeError("Failed to fetch"), { isWriteOperation: true }),
    ).toBe(String(t("clipper.errorUnknownWriteOutcome")));
    expect(
      formatLocalizedClipperError({ code: "INTERNAL_ERROR", message: RAW_ERROR }, { isWriteOperation: true }),
    ).toBe(String(t("clipper.errorUnknownWriteOutcome")));
    expect(
      formatLocalizedClipperError({ status: 401, message: RAW_ERROR }, { isWriteOperation: true }),
    ).toBe(String(t("clipper.errorUnauthorized")));
    expect(formatLocalizedClipperError(new Error(RAW_ERROR))).toBe(
      String(t("clipper.errorUnknown")),
    );
    initUiI18n("zh-CN");
    expect(
      formatLocalizedClipperError("TIMEOUT", { isWriteOperation: true, t: uiT }),
    ).toBe(String(uiT("clipper.errorUnknownWriteOutcome")));
    initUiI18n("en-US");
    expect(
      formatLocalizedClipperError("TIMEOUT", { isWriteOperation: false, t: uiT }),
    ).toBe(String(uiT("clipper.errorTimeout")));

    const redacted = redactClipperDetail(RAW_ERROR);
    expect(redacted).not.toContain(CANARY);
    expect(redacted).not.toContain("tok_canary");
    expect(redacted).not.toContain("/Users/secret");
    expect(redacted).toContain("[REDACTED]");
    expect(redacted).toContain("[PATH]");
    expect(redacted).toContain("[SQL]");
    expect(redacted).toContain("[STACK_FRAME]");

    const diag = formatRedactedDiagnostic({ status: 500, code: "INTERNAL_ERROR", message: RAW_ERROR });
    expect(diag).toBeDefined();
    expect(diag).not.toContain(CANARY);
    expect(diag).not.toContain("tok_canary");
    expect(diag).not.toContain("/Users/secret");
    expect(redactClipperDetail("x".repeat(1200)).length).toBeLessThanOrEqual(801);
  });

  test("template-utils propertiesJson validation does not leak raw JSON.parse exception details", () => {
    initInkadeI18n("en-US");
    const schema = createTemplateEditorSchema(t);
    const parsed = schema.safeParse({
      name: "JSON guard",
      description: "",
      enabled: true,
      priority: 0,
      triggers: [],
      behavior: "create",
      targetSpaceId: "",
      mirrorImages: true,
      saveHtmlSnapshot: true,
      titleTemplate: "{{title}}",
      tagsTemplate: "",
      contentTemplate: "{{content}}",
      propertiesJson: "{bad_json_canary",
      appendToDaily: false,
      dailyLineTemplate: "",
    });
    expect(parsed.success).toBe(false);
    const message = parsed.success ? "" : (parsed.error.issues[0]?.message ?? "");
    expect(message).not.toContain("bad_json_canary");
    expect(message).not.toContain("Unexpected token");
    expect(message).not.toContain("JSON Parse error");
  });
});


describe("@inkade/clipper webext origin match patterns & permission API failures", () => {
  let webExt: InstalledWebExtMock | null = null;

  afterEach(() => {
    webExt?.restore();
    webExt = null;
  });

  test("drops ports from match patterns and brackets IPv6 hosts", () => {
    expect(originPatternForUrl("http://localhost:3456/post")).toBe("http://localhost/*");
    expect(originPatternForUrl("https://example.com:8443/a")).toBe("https://example.com/*");
    expect(originPatternForUrl("http://[::1]:3456/health")).toBe("http://[::1]/*");
    expect(originPatternForUrl("file:///tmp/x")).toBeNull();
    expect(originPatternForUrl("not a url")).toBeNull();
  });

  test("queries/requests host permission with the portless pattern and distinguishes API failures", async () => {
    webExt = installWebExtMock();
    const seenOrigins: string[][] = [];
    const permissions = {
      contains: (input: { origins?: readonly string[] }) => {
        seenOrigins.push([...(input.origins ?? [])]);
        return Promise.resolve(true);
      },
      request: (input: { origins?: readonly string[] }) => {
        seenOrigins.push([...(input.origins ?? [])]);
        return Promise.resolve(true);
      },
    };
    webExt.chromeMock["permissions"] = permissions;
    expect(await hasHostOriginPermission("http://localhost:3456/page")).toBe(true);
    expect(await requestHostOriginPermission("http://localhost:3456/page")).toBe(true);
    expect(seenOrigins).toEqual([["http://localhost/*"], ["http://localhost/*"]]);

    const warnings: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    try {
      webExt.chromeMock["permissions"] = {
        contains: () => Promise.reject(new Error("Invalid pattern for origin")),
        request: () => Promise.reject(new Error("permissions API not supported")),
      };
      expect(await hasHostOriginPermission("http://localhost:3456/page")).toBe(false);
      expect(await requestHostOriginPermission("http://localhost:3456/page")).toBe(false);
      expect(warnings.some((entry) => String(entry[0]).includes("invalid_pattern"))).toBe(true);
      expect(warnings.some((entry) => String(entry[0]).includes("unsupported"))).toBe(true);
    } finally {
      console.warn = origWarn;
    }
  });
});

import { afterEach, describe, expect, test } from "bun:test";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import { makeSampleArticle } from "../test-helpers/fixtures.ts";
import { buildClipPayload, submitClipWithFeedback } from "./clip-submission.ts";
import { CLIPPER_MESSAGES } from "./runtime-protocol.ts";

describe("@inkade/clipper shared clip-submission", () => {
  let webExt: InstalledWebExtMock | null = null;

  afterEach(() => {
    webExt?.restore();
    webExt = null;
  });

  test("buildClipPayload normalizes page and article clip payloads cleanly", () => {
    const article = makeSampleArticle();
    const pagePayload = buildClipPayload({
      kind: "page",
      extracted: article,
      spaceId: "   ",
      title: "  Custom Title  ",
      tags: ["clip", "dev"],
    });
    expect(pagePayload.spaceId).toBeUndefined();
    expect(pagePayload.title).toBe("Custom Title");
    expect(pagePayload.tags).toEqual(["clip", "dev"]);

    const fallbackPage = buildClipPayload({
      kind: "page",
      extracted: article,
      title: "  ",
    });
    expect(fallbackPage.title).toBe(article.title);

    const articleMsg = buildClipPayload({
      kind: "article",
      article,
      dedupeByUrl: false,
      spaceId: " spc_notes ",
    });
    expect(articleMsg).toEqual({
      type: CLIPPER_MESSAGES.uiClipArticle,
      article,
      spaceId: "spc_notes",
      dedupeByUrl: false,
    });
  });

  test("submitClipWithFeedback dispatches via background worker when available and falls back to runDirect when unavailable", async () => {
    const events: string[] = [];
    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve({ ok: true, message: "Saved via BG" }),
    });

    const bgOk = await submitClipWithFeedback<{ readonly ok: boolean; readonly message?: string }, never>({
      message: { type: CLIPPER_MESSAGES.uiOpenDoc, documentId: "doc_1" },
      fallbackError: "failed",
      onBgSuccess: (res) => {
        events.push(`bg:${res.message ?? ""}`);
      },
      onDirectSuccess: () => {
        events.push("direct");
      },
    });
    expect(bgOk).toBe(true);
    expect(events).toEqual(["bg:Saved via BG"]);

    webExt.restore();
    webExt = null;
    events.length = 0;

    const directOk = await submitClipWithFeedback<
      { readonly ok: boolean },
      { readonly mirroredImages: number }
    >({
      message: { type: CLIPPER_MESSAGES.uiOpenDoc, documentId: "doc_1" },
      fallbackError: "failed",
      runDirect: () => Promise.resolve({ mirroredImages: 2 }),
      onDirectSuccess: (res) => {
        events.push(`direct:${res.mirroredImages}`);
      },
    });
    expect(directOk).toBe(true);
    expect(events).toEqual(["direct:2"]);
  });

  test("submitClipWithFeedback delegates offline fallback and surfaces unhandled errors via onError", async () => {
    const errors: string[] = [];
    let offlineWrapped = false;
    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve({ ok: false, error: "server timeout" }),
    });

    const ok = await submitClipWithFeedback({
      message: { type: CLIPPER_MESSAGES.uiOpenDoc, documentId: "doc_1" },
      fallbackError: "unknown",
      withOffline: async (run) => {
        offlineWrapped = true;
        await run();
      },
      onError: (err) => {
        errors.push(err instanceof Error ? err.message : String(err));
      },
    });

    expect(ok).toBe(false);
    expect(offlineWrapped).toBe(true);
    expect(errors).toEqual(["server timeout"]);
  });

  test("submitClipWithFeedback falls back to runDirect when sendMessage returns undefined/null or throws channel disconnect", async () => {
    const events: string[] = [];
    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve(undefined as never),
    });

    const okOnUndefined = await submitClipWithFeedback<
      { readonly ok: boolean },
      { readonly title: string }
    >({
      message: { type: CLIPPER_MESSAGES.bgClipPage },
      fallbackError: "bg failed",
      runDirect: () => Promise.resolve({ title: "Fallback Undefined" }),
      onDirectSuccess: (res) => {
        events.push(`direct:${res.title}`);
      },
    });
    expect(okOnUndefined).toBe(true);
    expect(events).toEqual(["direct:Fallback Undefined"]);

    webExt.restore();
    events.length = 0;
    webExt = installWebExtMock({
      runtimeSendMessage: () =>
        Promise.reject(new Error("Could not establish connection. Receiving end does not exist.")),
    });

    const okOnDisconnect = await submitClipWithFeedback<
      { readonly ok: boolean },
      { readonly title: string }
    >({
      message: { type: CLIPPER_MESSAGES.bgClipPage },
      fallbackError: "bg failed",
      runDirect: () => Promise.resolve({ title: "Fallback Disconnect" }),
      onDirectSuccess: (res) => {
        events.push(`direct:${res.title}`);
      },
    });
    expect(okOnDisconnect).toBe(true);
    expect(events).toEqual(["direct:Fallback Disconnect"]);

    // Explicit { ok: false, error } must NOT fall back to runDirect (no double write).
    webExt.restore();
    let directCalled = false;
    const surfaced: string[] = [];
    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve({ ok: false, error: "Scope write denied" }),
    });

    const explicitFail = await submitClipWithFeedback({
      message: { type: CLIPPER_MESSAGES.bgClipPage },
      fallbackError: "bg failed",
      runDirect: () => {
        directCalled = true;
        return Promise.resolve({});
      },
      onError: (err) => {
        surfaced.push(err instanceof Error ? err.message : String(err));
      },
    });
    expect(explicitFail).toBe(false);
    expect(directCalled).toBe(false);
    expect(surfaced).toEqual(["Scope write denied"]);
  });
});

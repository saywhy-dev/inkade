import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import {
  runPageAction,
  type PageActionResponse,
  type PageTranslate,
  type ToastInput,
} from "./page-actions.ts";

let reply: unknown = { ok: true };
let t: PageTranslate;

const fakeT = ((key: string, options?: { readonly error?: string }) =>
  options?.error ? `${key}|${options.error}` : key) as unknown as PageTranslate;

function collect() {
  const toasts: ToastInput[] = [];
  return { toasts, pushToast: (item: ToastInput) => toasts.push(item) };
}

describe("@inkade/clipper page-actions runPageAction", () => {
  let webExt: InstalledWebExtMock;

  beforeEach(() => {
    reply = { ok: true };
    t = fakeT;
    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve(reply),
    });
  });

  afterEach(() => {
    webExt.restore();
  });

  test("sends the payload and toasts the reply message with its open URL", async () => {
    reply = { ok: true, message: "Highlight saved", openUrl: "https://inkade.test/doc/1" };
    const { toasts, pushToast } = collect();

    await runPageAction({
      message: { type: "INKADE_UI_CLIP_ARTICLE", article: { title: "t" } },
      errorKey: "clipper.clipFailed",
      t,
      pushToast,
    });

    expect(webExt.sentMessages).toEqual([
      { type: "INKADE_UI_CLIP_ARTICLE", article: { title: "t" } },
    ]);
    expect(toasts).toEqual([
      { kind: "success", text: "Highlight saved", openUrl: "https://inkade.test/doc/1" },
    ]);
  });

  test("uses the fixed success key instead of the reply message, after the side effect", async () => {
    reply = { ok: true, message: "ignored", highlight: { id: "hl_1" } };
    const { toasts, pushToast } = collect();
    const order: string[] = [];

    await runPageAction<PageActionResponse & { readonly highlight?: { readonly id: string } }>({
      message: { type: "INKADE_UI_UPDATE_HIGHLIGHT" },
      errorKey: "clipper.highlightFailed",
      successKey: "clipper.highlightUpdated",
      t,
      pushToast: (item) => {
        order.push("toast");
        pushToast(item);
      },
      onSuccess: () => order.push("side-effect"),
    });

    expect(order).toEqual(["side-effect", "toast"]);
    expect(toasts).toEqual([{ kind: "success", text: "clipper.highlightUpdated" }]);
  });

  test("toasts the translated error key when the background replies ok: false", async () => {
    reply = { ok: false, error: "highlight limit reached" };
    const { toasts, pushToast } = collect();

    await runPageAction({
      message: { type: "INKADE_UI_CREATE_HIGHLIGHT" },
      errorKey: "clipper.highlightFailed",
      t,
      pushToast,
    });

    expect(toasts).toEqual([
      { kind: "error", text: "clipper.highlightFailed|clipper.errorUnknown" },
    ]);
  });

  test("localizes classified background error codes instead of exposing raw TIMEOUT or UNAUTHORIZED", async () => {
    const { toasts, pushToast } = collect();
    reply = { ok: false, error: "TIMEOUT" };
    await runPageAction({
      message: { type: "INKADE_UI_CREATE_HIGHLIGHT" },
      errorKey: "clipper.highlightFailed",
      t,
      pushToast,
    });
    reply = { ok: false, error: "UNAUTHORIZED" };
    await runPageAction({
      message: { type: "INKADE_UI_CREATE_HIGHLIGHT" },
      errorKey: "clipper.highlightFailed",
      t,
      pushToast,
    });
    expect(toasts).toEqual([
      { kind: "error", text: "clipper.highlightFailed|clipper.errorUnknownWriteOutcome" },
      { kind: "error", text: "clipper.highlightFailed|clipper.errorUnauthorized" },
    ]);
  });

  test("falls back to the generic failure text and swallows a throwing side effect", async () => {
    const { toasts, pushToast } = collect();

    await runPageAction({
      message: { type: "INKADE_UI_UPDATE_HIGHLIGHT" },
      errorKey: "clipper.highlightFailed",
      t,
      pushToast,
      onSuccess: () => {
        throw new Error("Failed");
      },
    });

    expect(toasts).toEqual([{ kind: "error", text: "clipper.highlightFailed|clipper.errorUnknown" }]);
  });

  test("toasts the error key when the extension runtime is missing", async () => {
    webExt.restore();
    delete (globalThis as Record<string, unknown>)["chrome"];
    const { toasts, pushToast } = collect();

    await runPageAction({
      message: { type: "INKADE_UI_CLIP_SELECTION" },
      errorKey: "clipper.clipFailed",
      t,
      pushToast,
    });

    expect(webExt.sentMessages).toEqual([]);
    expect(toasts).toEqual([
      { kind: "error", text: "clipper.clipFailed|clipper.errorUnknown" },
    ]);
  });

  test("C-P1-01: treats ok: true with authRequired: true as error and skips onSuccess", async () => {
    reply = {
      ok: true,
      queued: true,
      authRequired: true,
      message: "Token expired, queued safely",
    };
    const { toasts, pushToast } = collect();
    let onSuccessCalls = 0;

    const succeeded = await runPageAction({
      message: { type: "INKADE_UI_CREATE_HIGHLIGHT" },
      errorKey: "clipper.highlightFailed",
      successKey: "clipper.highlightUpdated",
      t,
      pushToast,
      onSuccess: () => {
        onSuccessCalls += 1;
      },
    });

    expect(succeeded).toBe(false);
    expect(onSuccessCalls).toBe(0);
    expect(toasts).toEqual([
      { kind: "error", text: "Token expired, queued safely" },
    ]);
  });
});

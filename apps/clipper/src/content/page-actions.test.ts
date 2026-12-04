import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  runPageAction,
  type PageActionResponse,
  type PageTranslate,
  type ToastInput,
} from "./page-actions.ts";

type Sent = Record<string, unknown>;

const sent: Sent[] = [];
let reply: unknown = { ok: true };
let t: PageTranslate;

const fakeT = ((key: string, options?: { readonly error?: string }) =>
  options?.error ? `${key}|${options.error}` : key) as unknown as PageTranslate;

function installRuntime(sendMessage: (payload: unknown) => Promise<unknown>) {
  (globalThis as unknown as { chrome?: unknown }).chrome = {
    runtime: {
      sendMessage: (payload: unknown) => {
        sent.push(payload as Sent);
        return sendMessage(payload);
      },
    },
  };
}

function collect() {
  const toasts: ToastInput[] = [];
  return { toasts, pushToast: (item: ToastInput) => toasts.push(item) };
}

describe("@inkade/clipper page-actions runPageAction", () => {
  beforeEach(() => {
    sent.length = 0;
    reply = { ok: true };
    t = fakeT;
    installRuntime(() => Promise.resolve(reply));
  });

  afterEach(() => {
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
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

    expect(sent).toEqual([{ type: "INKADE_UI_CLIP_ARTICLE", article: { title: "t" } }]);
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
      { kind: "error", text: "clipper.highlightFailed|highlight limit reached" },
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

    expect(toasts).toEqual([{ kind: "error", text: "clipper.highlightFailed|Failed" }]);
  });

  test("toasts the error key when the extension runtime is missing", async () => {
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
    const { toasts, pushToast } = collect();

    await runPageAction({
      message: { type: "INKADE_UI_CLIP_SELECTION" },
      errorKey: "clipper.clipFailed",
      t,
      pushToast,
    });

    expect(sent).toEqual([]);
    expect(toasts).toEqual([{ kind: "error", text: "clipper.clipFailed|Extension runtime unavailable" }]);
  });
});

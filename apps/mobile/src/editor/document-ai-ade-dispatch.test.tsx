import { InkadeClient } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { enUS } from "@inkade/i18n";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import {
  createMobileSeedState,
  createMockInkadeFetch,
} from "../test-utils/rn-mock-client.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";

let DocumentAiAdeSheet: typeof import("./DocumentAiAdeSheet.tsx").DocumentAiAdeSheet;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  DocumentAiAdeSheet = (await import("./DocumentAiAdeSheet.tsx")).DocumentAiAdeSheet;
});

afterEach(async () => {
  if (activeScreen) {
    const screen = activeScreen;
    activeScreen = null;
    await screen.unmount();
  }
});

afterAll(() => {
  activeScreen = null;
});

describe("DocumentAiAdeSheet rewrite & ask tabs (no fake ade dispatch tab)", () => {
  test("exposes only Rewrite and Ask tabs with zero ade dispatch controls or bridge queries", async () => {
    const seed = createMobileSeedState();
    const document = seed.documents[0]!;
    const baseFetch = createMockInkadeFetch(seed);
    const requestedPaths: string[] = [];
    const customFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const path = new URL(url, "http://127.0.0.1:3456").pathname;
      requestedPaths.push(path);
      return baseFetch(input, init);
    };
    const client = new InkadeClient({ baseUrl: "http://127.0.0.1:3456", fetch: customFetch });

    const screen = await renderMobileScreen(
      <InkadeSdkProvider client={client}>
        <DocumentAiAdeSheet
          visible
          initialTab="rewrite"
          document={document}
          displayTitle={document.title}
          selection={{ documentId: document.id, quote: "Offline-first sync notes." }}
          onApplyRewrite={() => Promise.resolve(true)}
          onClearSelection={() => undefined}
          onClose={() => undefined}
        />
      </InkadeSdkProvider>,
    );
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("doc-ai-rewrite-submit-btn"));
    expect(screen.queryByText(enUS.mobile.doc.aiRewriteTitle)).toBeTruthy();
    expect(screen.queryByText(enUS.mobile.doc.aiAskTitle)).toBeTruthy();
    expect(screen.queryByTestId("doc-ade-submit-btn")).toBeNull();
    expect(screen.queryByTestId("doc-ade-input")).toBeNull();
    expect(requestedPaths.some((p) => p.includes("/wake/sessions") || p.includes("/thread-bindings"))).toBe(false);
  });

  test("preserves error state when streaming fails and clears it when switching tabs", async () => {
    const seed = createMobileSeedState();
    const document = seed.documents[0]!;
    const baseFetch = createMockInkadeFetch(seed);
    const customFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const path = new URL(url, "http://127.0.0.1:3456").pathname;
      if (path.includes("/ai/rewrite")) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: { code: "INTERNAL_ERROR", message: "boom" } }), {
            status: 500,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return baseFetch(input, init);
    };
    const client = new InkadeClient({ baseUrl: "http://127.0.0.1:3456", fetch: customFetch });

    const screen = await renderMobileScreen(
      <InkadeSdkProvider client={client}>
        <DocumentAiAdeSheet
          visible
          initialTab="rewrite"
          document={document}
          displayTitle={document.title}
          selection={{ documentId: document.id, quote: "Offline-first sync notes." }}
          onApplyRewrite={() => Promise.resolve(true)}
          onClearSelection={() => undefined}
          onClose={() => undefined}
        />
      </InkadeSdkProvider>,
    );
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("doc-ai-rewrite-submit-btn"));
    await screen.press(screen.getByTestId("doc-ai-rewrite-submit-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-ai-ade-error"));
    expect(screen.getByTestId("doc-ai-ade-error").textContent).toContain(enUS.mobile.doc.aiRewriteError);

    // Switching tabs resets taskState back to idle and clears the error banner
    await screen.press(screen.getByText(enUS.mobile.doc.aiAskTitle));
    await screen.waitFor(() => screen.queryByTestId("doc-ai-ade-error") === null);
    expect(screen.queryByTestId("doc-ai-ask-submit-btn")).toBeTruthy();
  });
});

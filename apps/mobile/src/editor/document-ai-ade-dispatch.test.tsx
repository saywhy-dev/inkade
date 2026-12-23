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
          onApplyRewrite={() => Promise.resolve({ applied: true })}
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
          onApplyRewrite={() => Promise.resolve({ applied: true })}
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

  test("preserves rewrittenText when document.version increments and rejects apply with exact conflict detail", async () => {
    const seed = createMobileSeedState();
    const document = seed.documents[0]!;
    const baseFetch = createMockInkadeFetch(seed);
    const customFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const path = new URL(url, "http://127.0.0.1:3456").pathname;
      if (path.includes("/ai/rewrite")) {
        const encoder = new TextEncoder();
        const body = new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ type: "delta", text: "Polished offline sync notes." })}\n\n`,
              ),
            );
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ type: "done", fullText: "Polished offline sync notes." })}\n\n`,
              ),
            );
            controller.close();
          },
        });
        return Promise.resolve(
          new Response(body, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          }),
        );
      }
      return baseFetch(input, init);
    };
    const client = new InkadeClient({ baseUrl: "http://127.0.0.1:3456", fetch: customFetch });
    const { act, useState } = await import("react");
    let applyCalls = 0;
    let updateDoc: ((next: typeof document) => void) | null = null;
    let updateApply: ((fn: () => Promise<{ readonly applied: boolean; readonly error?: string | undefined }>) => void) | null = null;
    let updateSelection: ((sel: { readonly documentId: string; readonly quote: string }) => void) | null = null;

    function TestHost() {
      const [doc, setDoc] = useState(document);
      const [applyFn, setApplyFn] = useState<
        () => Promise<{ readonly applied: boolean; readonly error?: string | undefined }>
      >(() => () => {
        applyCalls += 1;
        return Promise.resolve({ applied: false, error: "AMBIGUOUS_MATCH" });
      });
      const [sel, setSel] = useState<{ readonly documentId: string; readonly quote: string }>({
        documentId: document.id,
        quote: "Offline-first sync notes.",
      });
      updateDoc = setDoc;
      updateApply = (fn) => setApplyFn(() => fn);
      updateSelection = setSel;
      return (
        <InkadeSdkProvider client={client}>
          <DocumentAiAdeSheet
            visible
            initialTab="rewrite"
            document={doc}
            displayTitle={doc.title}
            selection={sel}
            onApplyRewrite={applyFn}
            onClearSelection={() => undefined}
            onClose={() => undefined}
          />
        </InkadeSdkProvider>
      );
    }

    const screen = await renderMobileScreen(<TestHost />);
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("doc-ai-rewrite-submit-btn"));
    await screen.press(screen.getByTestId("doc-ai-rewrite-submit-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-ai-apply-btn"));

    // Simulate background sync bumping document.version while sheet stays open.
    await act(async () => {
      updateDoc?.({ ...document, version: document.version + 1 });
      await Promise.resolve();
    });

    // Candidate diff & copy button must remain preserved across version bump.
    expect(screen.queryByTestId("doc-ai-diff-preview")).toBeTruthy();
    expect(screen.queryByTestId("doc-ai-copy-candidate-btn")).toBeTruthy();
    await screen.press(screen.getByTestId("doc-ai-apply-btn"));
    const errorEl = await screen.waitFor(() => screen.queryByTestId("doc-ai-ade-error"));
    expect(errorEl.textContent).toContain(enUS.editor.aiConflictVersionMismatch);
    expect(applyCalls).toBe(0);
    expect(screen.queryByTestId("doc-ai-copy-candidate-btn")).toBeTruthy();

    // Same version, structured error returned directly -> detail shown with zero passive-effect race.
    await act(async () => {
      updateDoc?.(document);
      updateApply?.(() => Promise.resolve({ applied: false, error: "AMBIGUOUS_MATCH" }));
      await Promise.resolve();
    });
    await screen.press(screen.getByTestId("doc-ai-apply-btn"));
    const matchError = await screen.waitFor(() => screen.queryByTestId("doc-ai-ade-error"));
    expect(matchError.textContent).toContain(enUS.editor.aiConflictTitle);

    // Mismatched selection.documentId -> rejected cleanly with DOCUMENT_MISMATCH detail.
    await act(async () => {
      updateSelection?.({ documentId: "doc_other_mismatch", quote: "Offline-first sync notes." });
      await Promise.resolve();
    });
    await screen.press(screen.getByTestId("doc-ai-rewrite-submit-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-ai-apply-btn"));
    await screen.press(screen.getByTestId("doc-ai-apply-btn"));
    const docMismatchError = await screen.waitFor(() => screen.queryByTestId("doc-ai-ade-error"));
    expect(docMismatchError.textContent).toContain(enUS.editor.aiConflictDocumentMismatch);
  });
});

import "./test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { MOBILE_BRIDGE_SESSION_TOKEN_PARAM } from "@inkade/core/pure";
import { parseMobileCanvasMessage } from "@inkade/core/mobile-bridge";
import React, { act } from "react";
import {
  createRoot,
  installEditorHostDomHarness,
  type EditorHostDomHarness,
} from "./test-utils/dom-harness.ts";
import { wrapWithInkadeI18n } from "./test-utils/render-with-i18n.tsx";
import { MobileEditorCanvasErrorBoundary } from "./index.ts";

describe("MobileEditorCanvasErrorBoundary", () => {
  let harness: EditorHostDomHarness | null = null;
  let root: ReturnType<typeof createRoot> | null = null;
  const prevError = console.error;

  afterEach(async () => {
    console.error = prevError;
    if (root) {
      const toUnmount = root;
      root = null;
      await act(async () => {
        toUnmount.unmount();
        await Promise.resolve();
      });
    }
    harness?.cleanup();
    harness = null;
  });

  test("catches a canvas crash, renders recovery UI, and posts an error event over the session-token bridge", async () => {
    console.error = () => {};
    const token = "error_boundary_token_123456";
    harness = installEditorHostDomHarness({
      locale: "en-US",
      url: `http://localhost/mobile-editor/doc_crash?${MOBILE_BRIDGE_SESSION_TOKEN_PARAM}=${token}`,
    });
    const posted: Array<Record<string, unknown>> = [];
    window.ReactNativeWebView = {
      postMessage(raw: string) {
        const parsed = parseMobileCanvasMessage(raw) as Record<string, unknown> | null;
        expect(parsed).not.toBeNull();
        posted.push(JSON.parse(raw) as Record<string, unknown>);
      },
    };
    let shouldCrash = true;
    function Child(): React.ReactElement {
      if (shouldCrash) throw new Error("canvas exploded");
      return <div data-testid="recovered-canvas">Recovered</div>;
    }
    root = createRoot(harness.container);
    await act(async () => {
      root!.render(
        wrapWithInkadeI18n(
          <MobileEditorCanvasErrorBoundary docId="doc_crash">
            <Child />
          </MobileEditorCanvasErrorBoundary>,
        ),
      );
      await Promise.resolve();
    });

    const fallback = harness.container.querySelector('[data-slot="mobile-editor-error-boundary"]');
    expect(fallback).not.toBeNull();
    expect(fallback?.textContent).toContain("Editor canvas crashed");
    expect(fallback?.textContent).toContain("Reload editor");
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      kind: "runtime_error",
      documentId: "doc_crash",
      protocolVersion: 2,
      sessionToken: token,
    });
    expect(String(posted[0]?.error)).toContain("canvas exploded");
    expect(typeof posted[0]?.componentStack).toBe("string");

    shouldCrash = false;
    const reloadButton = fallback?.querySelector("button");
    expect(reloadButton).not.toBeNull();
    await act(async () => {
      reloadButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(harness.container.querySelector('[data-testid="recovered-canvas"]')?.textContent).toBe(
      "Recovered",
    );
  });
});

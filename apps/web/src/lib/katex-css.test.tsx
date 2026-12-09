import "../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../test-utils/dom-harness.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { createTestInkadeClient } from "../test-utils/factories.ts";
import { loadKatexStylesheetOnce } from "./katex-css.ts";
import { useAskStream } from "../components/ask/useAskStream.ts";

describe("loadKatexStylesheetOnce", () => {
  test("a failed chunk load is retried on the next mount instead of disabling math for the session", async () => {
    const attempts: string[] = [];
    const firstLoad = await loadKatexStylesheetOnce(() => {
      attempts.push("reject");
      return Promise.reject(new Error("vendor-katex chunk 404"));
    });
    expect(firstLoad).toBe(false);

    const secondLoad = await loadKatexStylesheetOnce(() => {
      attempts.push("resolve");
      return Promise.resolve({});
    });
    expect(secondLoad).toBe(true);
    expect(attempts).toEqual(["reject", "resolve"]);

    const thirdLoad = await loadKatexStylesheetOnce(() => {
      attempts.push("resolve-again");
      return Promise.resolve({});
    });
    expect(thirdLoad).toBe(true);
    expect(attempts).toEqual(["reject", "resolve"]);
  });
});

describe("useAskStream unmount", () => {
  let harness: WebDomHarness;

  beforeEach(() => {
    harness = installWebDomHarness();
  });

  afterEach(() => {
    harness.cleanup();
  });

  test("aborts the in-flight answer when the panel unmounts", async () => {
    const signals: AbortSignal[] = [];
    const client = createTestInkadeClient();
    Object.defineProperty(client.ai, "askStream", {
      configurable: true,
      value: (_input: unknown, options: { readonly signal?: AbortSignal }) => {
        if (options.signal) signals.push(options.signal);
        return new Promise(() => {
          /* stays pending until aborted, mirroring a live SSE generation */
        });
      },
    });

    const handles: { current: ReturnType<typeof useAskStream> | null } = { current: null };
    function Probe(): null {
      handles.current = useAskStream("zh-CN");
      return null;
    }
    const rendered = await renderWithApp(<Probe />, { client });

    await act(async () => {
      void handles.current!.runAsk("What changed this week?", {
        contextMode: "all",
        selectedSpaceId: "",
        selectedViewId: "",
        selectedTag: "",
        selectedDocIds: [],
        searchMode: "hybrid",
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(false);

    await rendered.unmount();

    expect(signals[0]!.aborted).toBe(true);
  });
});

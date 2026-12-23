import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { asDocumentId } from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { toastManager } from "@inkade/ui/primitives";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { usePopupStore } from "../stores/popup-store.ts";
import { useClipperCaptureShell } from "./clipper-page-bootstrap.tsx";
import { statusSuccess, type ClipperUiStatus } from "./clipper-ui-helpers.ts";
import { useClipperToastBridge } from "./useClipperToastBridge.ts";

function setupDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "https://example.com/",
  });
  const savedWindow = globalThis.window;
  const savedDocument = globalThis.document;
  const savedAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined })
    .IS_REACT_ACT_ENVIRONMENT;
  (globalThis as unknown as { window: unknown }).window = dom.window;
  (globalThis as unknown as { document: unknown }).document = dom.window.document;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT = true;
  return {
    rootEl: dom.window.document.getElementById("root")!,
    restore: () => {
      (globalThis as unknown as { window: unknown }).window = savedWindow;
      (globalThis as unknown as { document: unknown }).document = savedDocument;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
        savedAct;
      dom.window.close();
    },
  };
}

describe("Clipper W0-05 popup receipt & toast bridge decoupling", () => {
  let root: Root | null = null;
  let restoreDom: (() => void) | null = null;

  beforeEach(() => {
    initInkadeI18n("en-US");
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    restoreDom?.();
    restoreDom = null;
  });

  test("omitting onClear keeps persistent status intact across toast close and deduplicates re-renders", () => {
    const env = setupDom();
    restoreDom = env.restore;

    let capturedOnClose: (() => void) | undefined;
    const addSpy = spyOn(toastManager, "add").mockImplementation((opts) => {
      capturedOnClose = opts.onClose;
      return "toast-1";
    });
    const closeSpy = spyOn(toastManager, "close").mockImplementation(() => undefined);

    const observed: { status: ClipperUiStatus | null; toastActive: boolean } = {
      status: null,
      toastActive: false,
    };

    function Harness({
      status,
      tick,
    }: {
      readonly status: ClipperUiStatus | null;
      readonly tick: number;
    }) {
      observed.status = status;
      const { toastActive } = useClipperToastBridge({ status });
      observed.toastActive = toastActive;
      return <div data-has-status={String(Boolean(status))} data-tick={String(tick)} />;
    }

    const savedStatus = statusSuccess("Saved article", asDocumentId("doc_saved_1"));
    root = createRoot(env.rootEl);

    try {
      act(() => {
        root?.render(<Harness status={savedStatus} tick={0} />);
      });
      expect(addSpy).toHaveBeenCalledTimes(1);
      expect(observed.toastActive).toBe(true);
      expect(observed.status).toBe(savedStatus);

      // Re-rendering with the same status reference must not emit a duplicate toast.
      act(() => {
        root?.render(<Harness status={savedStatus} tick={1} />);
      });
      expect(addSpy).toHaveBeenCalledTimes(1);

      // Toast dismissal clears toastActive without touching the persistent receipt status.
      act(() => {
        capturedOnClose?.();
      });
      expect(observed.toastActive).toBe(false);
      expect(observed.status).toBe(savedStatus);

      // A new distinct status object still emits a fresh toast.
      const nextStatus = statusSuccess("Updated tags", asDocumentId("doc_saved_1"));
      act(() => {
        root?.render(<Harness status={nextStatus} tick={2} />);
      });
      expect(addSpy).toHaveBeenCalledTimes(2);
      expect(observed.toastActive).toBe(true);
      expect(observed.status).toBe(nextStatus);
    } finally {
      addSpy.mockRestore();
      closeSpy.mockRestore();
    }
  });

  test("useClipperCaptureShell with preserveStatus keeps popup store status intact after toast closes", () => {
    const env = setupDom();
    restoreDom = env.restore;
    let capturedOnClose: (() => void) | undefined;
    const addSpy = spyOn(toastManager, "add").mockImplementation((opts) => {
      capturedOnClose = opts.onClose;
      return "toast-shell-1";
    });
    const closeSpy = spyOn(toastManager, "close").mockImplementation(() => undefined);

    const savedStatus = statusSuccess("Saved to Inbox", asDocumentId("doc_shell_1"));
    usePopupStore.setState({ status: null });

    let latestToastActive = false;
    function ShellHarness() {
      const store = usePopupStore();
      const shell = useClipperCaptureShell(store, true, { preserveStatus: true });
      latestToastActive = shell.toastActive;
      return null;
    }

    root = createRoot(env.rootEl);
    try {
      act(() => {
        root?.render(<ShellHarness />);
      });
      act(() => {
        usePopupStore.setState({ status: savedStatus });
      });
      expect(addSpy).toHaveBeenCalledTimes(1);
      expect(latestToastActive).toBe(true);
      expect(usePopupStore.getState().status).toBe(savedStatus);

      act(() => {
        capturedOnClose?.();
      });
      expect(latestToastActive).toBe(false);
      expect(usePopupStore.getState().status).toBe(savedStatus);
    } finally {
      act(() => {
        usePopupStore.setState({ status: null });
      });
      addSpy.mockRestore();
      closeSpy.mockRestore();
    }
  });
});

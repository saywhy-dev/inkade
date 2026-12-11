import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asDocumentId, asHighlightId, asWorkspaceId } from "@inkade/core";
import type { DocumentHighlight } from "@inkade/core/clipper-lite";
import { initInkadeI18n, t } from "@inkade/i18n/clipper";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import { deleteHighlightWithUndo } from "./page-highlight-actions.ts";
import type { ToastInput } from "./page-actions.ts";

const HIGHLIGHT: DocumentHighlight = {
  id: asHighlightId("hl_delete_regression"),
  workspaceId: asWorkspaceId("ws_1"),
  documentId: asDocumentId("doc_1"),
  anchorKind: "quote",
  quote: "Quoted sentence",
  prefixContext: "",
  suffixContext: "",
  color: "amber",
  noteMarkdown: "",
  bindingId: null,
  status: "open",
  resolvedAt: null,
  resolvedByType: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

function runDelete(webExt: InstalledWebExtMock): {
  readonly toasts: ToastInput[];
  readonly highlights: DocumentHighlight[][];
  readonly commit: () => Promise<void>;
} {
  const toasts: ToastInput[] = [];
  const highlights: DocumentHighlight[][] = [];
  let current: readonly DocumentHighlight[] = [HIGHLIGHT];
  deleteHighlightWithUndo({
    highlight: HIGHLIGHT,
    documentId: HIGHLIGHT.documentId,
    setHighlights: (updater) => {
      current = typeof updater === "function" ? updater(current) : updater;
      highlights.push([...current]);
    },
    pushToast: (toast) => {
      toasts.push(toast);
    },
    t,
  });
  const undoToast = toasts[0];
  return {
    toasts,
    highlights,
    commit: async () => {
      undoToast?.onCommit?.();
      // Let the awaited background reply settle onto the task queue.
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
      void webExt;
    },
  };
}

describe("@inkade/clipper page highlight delete acknowledgement", () => {
  let webExt: InstalledWebExtMock;

  beforeEach(() => {
    initInkadeI18n("zh-CN");
  });

  afterEach(() => {
    webExt?.restore();
  });

  test("S11-F06: a resolved { ok: false } reply restores the highlight and surfaces an error", async () => {
    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve({ ok: false, error: "HTTP 403: forbidden" }),
    });
    const run = runDelete(webExt);
    // Optimistic removal happens first.
    expect(run.highlights).toEqual([[]]);

    await run.commit();

    expect(run.highlights.at(-1)).toEqual([HIGHLIGHT]);
    const errorToast = run.toasts.find((toast) => toast.kind === "error");
    expect(errorToast).toBeDefined();
    expect(errorToast?.text).toContain("HTTP 403: forbidden");
  });

  test("a successful delete keeps the optimistic state", async () => {
    webExt = installWebExtMock({ runtimeSendMessage: () => Promise.resolve({ ok: true }) });
    const run = runDelete(webExt);
    await run.commit();

    expect(run.highlights.at(-1)).toEqual([]);
    expect(run.toasts.some((toast) => toast.kind === "error")).toBe(false);
  });
});

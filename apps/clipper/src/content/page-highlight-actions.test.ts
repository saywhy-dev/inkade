import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  type EntityCommentRecord,
} from "@inkade/core/clipper-lite";
import { initInkadeI18n, t } from "@inkade/i18n/clipper";
import { JSDOM } from "jsdom";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import { computeHighlightGeometries } from "./highlight-renderer.ts";
import { deleteHighlightWithUndo, scrollToHighlightInPage } from "./page-highlight-actions.ts";
import type { ToastInput } from "./page-actions.ts";

const DOC_ID = asDocumentId("doc_1");

const HIGHLIGHT: EntityCommentRecord = {
  id: asEntityCommentId("cmt_delete_regression"),
  workspaceId: "ws_1" as EntityCommentRecord["workspaceId"],
  spaceId: asSpaceId("spc_1"),
  targetType: "document",
  targetId: DOC_ID,
  parentId: null,
  anchorKind: "text_quote",
  color: "amber",
  anchor: {
    quote: "Quoted sentence",
    prefixContext: "",
    suffixContext: "",
  },
  bodyMarkdown: "",
  status: "open",
  trustTier: "owner_authored",
  authorType: "human",
  authorId: null,
  authorName: "",
  bindingId: null,
  wakeEventId: null,
  sentToAgentAt: null,
  resolvedAt: null,
  resolvedByType: null,
  version: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  deletedAt: null,
};

function runDelete(webExt: InstalledWebExtMock): {
  readonly toasts: ToastInput[];
  readonly highlights: EntityCommentRecord[][];
  readonly commit: () => Promise<void>;
} {
  const toasts: ToastInput[] = [];
  const highlights: EntityCommentRecord[][] = [];
  let current: readonly EntityCommentRecord[] = [HIGHLIGHT];
  deleteHighlightWithUndo({
    highlight: HIGHLIGHT,
    documentId: DOC_ID,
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
    expect(errorToast?.text).toContain(String(t("clipper.errorForbidden")));
    expect(errorToast?.text).not.toContain("HTTP 403: forbidden");
  });

  test("a successful delete keeps the optimistic state", async () => {
    webExt = installWebExtMock({ runtimeSendMessage: () => Promise.resolve({ ok: true }) });
    const run = runDelete(webExt);
    await run.commit();

    expect(run.highlights.at(-1)).toEqual([]);
    expect(run.toasts.some((toast) => toast.kind === "error")).toBe(false);
  });

  test("computeHighlightGeometries and scrollToHighlightInPage skip anchorKind='entity' safely", () => {
    const dom = new JSDOM("<!doctype html><html><body><p>Quoted sentence in DOM</p></body></html>");
    const docHighlight: EntityCommentRecord = {
      ...HIGHLIGHT,
      id: asEntityCommentId("cmt_doc_discussion"),
      anchorKind: "entity",
      anchor: null,
      bodyMarkdown: "Whole-document note",
    };

    const geoms = computeHighlightGeometries(dom.window.document, [docHighlight]);
    expect(geoms).toEqual([]);

    const hadDoc = Object.prototype.hasOwnProperty.call(globalThis, "document");
    const prevDoc = globalThis.document;
    Object.defineProperty(globalThis, "document", {
      value: dom.window.document,
      configurable: true,
      writable: true,
    });
    try {
      const scrolled = scrollToHighlightInPage({
        highlights: [docHighlight],
        highlightId: docHighlight.id,
        readerOpen: false,
        readerArticleEl: null,
        onPulse: () => {
          throw new Error("should not pulse document-level discussion");
        },
      });
      expect(scrolled).toBe(false);
    } finally {
      if (hadDoc) {
        Object.defineProperty(globalThis, "document", {
          value: prevDoc,
          configurable: true,
          writable: true,
        });
      } else {
        Reflect.deleteProperty(globalThis, "document");
      }
      dom.window.close();
    }
  });
});

import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asOutlineNodeId } from "@inkade/core";
import type { ArticleEditorHandle } from "@inkade/editor";
import { act, createElement, useRef, useState } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc, makeTestNode } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { clearUserScopedLocalStorage } from "../../lib/user-scoped-storage.ts";
import { useDocumentEmergencyDraftLifecycle } from "../docs/useDocumentEmergencyDraftLifecycle.ts";
import {
  clearWebArticleEmergencyDraft,
  clearWebArticleEmergencyDraftIfUnchanged,
  clearWebOutlineEmergencyOps,
  flushWebArticleDraftOnSuspend,
  getWebDraftSafetyController,
  readWebArticleEmergencyDraft,
  readWebOutlineEmergencyOps,
  recordWebOutlineEmergencyOps,
  resetWebDraftSafetyControllersForTesting,
  WEB_DRAFT_ENTITY_TYPES,
  writeWebArticleEmergencyDraft,
} from "./web-draft-safety-store.ts";

const SCOPE_A = "https://draft-singleton-a.test";
const SCOPE_B = "https://draft-singleton-b.test";
const DOC_A = asDocumentId("doc_singleton_a");
const DOC_B = asDocumentId("doc_singleton_b");

describe("web-draft-safety-store singleton DraftSafetyController", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    resetWebDraftSafetyControllersForTesting();
    harness?.cleanup();
    harness = null;
  });

  it("returns one shared controller per workspaceScope and isolates across scopes", () => {
    harness = installWebDomHarness({ url: SCOPE_A, locale: "en-US" });
    const ctrlA1 = getWebDraftSafetyController(SCOPE_A);
    const ctrlA2 = getWebDraftSafetyController(SCOPE_A);
    const ctrlB = getWebDraftSafetyController(SCOPE_B);

    expect(ctrlA1).toBe(ctrlA2);
    expect(ctrlA1).not.toBe(ctrlB);
  });

  it("persists and clears article and outline drafts through the singleton using unchanged physical prefixes", async () => {
    harness = installWebDomHarness({ url: SCOPE_A, locale: "en-US" });
    const ctrl = getWebDraftSafetyController(SCOPE_A);

    const wroteArticle = writeWebArticleEmergencyDraft(SCOPE_A, {
      documentId: DOC_A,
      baseVersion: 2,
      cleanMarkdown: "clean",
      contentMarkdown: "dirty article",
      updatedAt: "2026-12-21T01:00:00.000Z",
    });
    expect(wroteArticle).toBe(true);
    await Promise.resolve();
    const articleKey = `inkade:doc-emergency-draft:v1:${SCOPE_A}:${DOC_A}`;
    expect(harness.window.localStorage.getItem(articleKey)).not.toBeNull();
    expect(ctrl.getEntityState(WEB_DRAFT_ENTITY_TYPES.article, DOC_A).status).toBe("persisted");

    const firstSnap = readWebArticleEmergencyDraft(SCOPE_A, DOC_A);
    expect(firstSnap?.contentMarkdown).toBe("dirty article");

    expect(
      writeWebArticleEmergencyDraft(SCOPE_A, {
        documentId: DOC_A,
        baseVersion: 2,
        cleanMarkdown: "clean",
        contentMarkdown: "newer dirty article",
        updatedAt: "2026-12-21T01:00:05.000Z",
      }),
    ).toBe(true);
    await Promise.resolve();
    expect(clearWebArticleEmergencyDraftIfUnchanged(SCOPE_A, DOC_A, firstSnap!)).toBe(false);
    expect(readWebArticleEmergencyDraft(SCOPE_A, DOC_A)?.contentMarkdown).toBe("newer dirty article");

    const secondSnap = readWebArticleEmergencyDraft(SCOPE_A, DOC_A);
    expect(clearWebArticleEmergencyDraftIfUnchanged(SCOPE_A, DOC_A, secondSnap!)).toBe(true);
    expect(harness.window.localStorage.getItem(articleKey)).toBeNull();
    expect(ctrl.getEntityState(WEB_DRAFT_ENTITY_TYPES.article, DOC_A).status).toBe("clean");

    const outlineSnap = recordWebOutlineEmergencyOps(
      SCOPE_A,
      DOC_B,
      [{ op: "update", nodeId: asOutlineNodeId("nod_1"), contentMarkdown: "Updated node" }],
      [makeTestNode({ id: asOutlineNodeId("nod_1"), documentId: DOC_B })],
    );
    expect(outlineSnap).not.toBeNull();
    await Promise.resolve();
    const outlineKey = `inkade:outline-emergency-ops:v1:${SCOPE_A}:${DOC_B}`;
    expect(harness.window.localStorage.getItem(outlineKey)).not.toBeNull();
    expect(ctrl.getEntityState(WEB_DRAFT_ENTITY_TYPES.outline, DOC_B).status).toBe("persisted");
    expect(readWebOutlineEmergencyOps(SCOPE_A, DOC_B)?.operations).toHaveLength(1);

    clearWebOutlineEmergencyOps(SCOPE_A, DOC_B);
    expect(harness.window.localStorage.getItem(outlineKey)).toBeNull();
    expect(ctrl.getEntityState(WEB_DRAFT_ENTITY_TYPES.outline, DOC_B).status).toBe("clean");
  });

  it("reports synchronous failure when underlying localStorage quota write fails", async () => {
    harness = installWebDomHarness({ url: SCOPE_A, locale: "en-US" });
    const storageProto = Object.getPrototypeOf(harness.window.localStorage) as Storage;
    const origSetItem = Object.getOwnPropertyDescriptor(storageProto, "setItem");
    Object.defineProperty(storageProto, "setItem", {
      configurable: true,
      value: () => {
        throw new Error("QuotaExceededError");
      },
    });
    const origWarn = console.warn;
    console.warn = () => undefined;
    try {
      const ok = writeWebArticleEmergencyDraft(SCOPE_A, {
        documentId: DOC_A,
        baseVersion: 1,
        cleanMarkdown: "clean",
        contentMarkdown: "unsaved",
        updatedAt: "2026-12-21T01:05:00.000Z",
      });
      expect(ok).toBe(false);
      await Promise.resolve();
      expect(
        getWebDraftSafetyController(SCOPE_A).getEntityState(WEB_DRAFT_ENTITY_TYPES.article, DOC_A)
          .status,
      ).toBe("failed");
    } finally {
      console.warn = origWarn;
      if (origSetItem) Object.defineProperty(storageProto, "setItem", origSetItem);
    }
  });

  it("keeps the singleton controller alive when one of multiple mounted components unmounts", async () => {
    const clientScope = "http://localhost:3456";
    harness = installWebDomHarness({ url: clientScope, locale: "en-US" });
    const client = createTestInkadeClient(() => Promise.reject(new TypeError("offline")));
    const queryClient = createTestQueryClient();
    const singletonBefore = getWebDraftSafetyController(clientScope);
    const docA = makeTestDoc({ id: DOC_A, version: 1, contentMarkdown: "base A" });
    const docB = makeTestDoc({ id: DOC_B, version: 1, contentMarkdown: "base B" });

    function DraftConsumer({
      doc,
      draft,
    }: {
      readonly doc: typeof docA;
      readonly draft: string;
    }) {
      const [draftMarkdown, setDraftMarkdown] = useState(draft);
      const [isDirty, setIsDirty] = useState(true);
      const [, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "unsaved">("unsaved");
      const latestDraftRef = useRef(draft);
      const lastCleanServerBodyRef = useRef<string | null>(doc.contentMarkdown);
      const editorRef = useRef<ArticleEditorHandle | null>({
        focusStart: () => undefined,
        focusEnd: () => undefined,
        flushMarkdown: () => latestDraftRef.current,
        hasPendingChanges: () => true,
        getMode: () => "rich",
        setMode: () => undefined,
        toggleToolbar: () => undefined,
        replaceRangeWithWikilink: () => undefined,
        executeCommand: () => false,
        getSelectionState: (isDirty = false) => ({
          activeMarks: [],
          activeBlock: "paragraph",
          isOutline: false,
          canIndent: false,
          canOutdent: false,
          canMoveUp: false,
          canMoveDown: false,
          canUndo: false,
          canRedo: false,
          zoomBreadcrumb: [],
          isDirty,
        }),
        getSelectionRange: () => null,
        setSelectionRange: () => false,
        detectActiveTrigger: () => null,
        insertAtTrigger: () => false,
        setFindQuery: () => ({ current: 0, total: 0 }),
        stepFindMatch: () => ({ current: 0, total: 0 }),
        clearFind: () => undefined,
        setImeSuppressed: () => undefined,
        subscribeSelectionChange: () => () => undefined,
      });

      useDocumentEmergencyDraftLifecycle({
        cancelDebouncedAutosave: () => undefined,
        canonicalEditorBody: doc.contentMarkdown,
        conflictServerDoc: null,
        doc,
        documentId: doc.id,
        draftMarkdown,
        editorRef,
        hasConflict: false,
        isDirty,
        isReadOnly: false,
        latestDraftRef,
        lastCleanServerBodyRef,
        saveMutation: {
          mutateAsync: () => Promise.resolve(doc),
        } as unknown as Parameters<typeof useDocumentEmergencyDraftLifecycle>[0]["saveMutation"],
        setAutosaveStatus,
        setConflict: () => undefined,
        setDraftMarkdown,
        setIsDirty,
      });

      return createElement("div", { "data-doc-id": doc.id }, draftMarkdown);
    }

    function DualMountHost({ showFirst }: { readonly showFirst: boolean }) {
      return createElement(
        "div",
        null,
        showFirst ? createElement(DraftConsumer, { doc: docA, draft: "edited A" }) : null,
        createElement(DraftConsumer, { doc: docB, draft: "edited B" }),
      );
    }

    const handle = await renderWithApp(createElement(DualMountHost, { showFirst: true }), {
      client,
      container: harness.container,
      queryClient,
    });
    try {
      expect(getWebDraftSafetyController(clientScope)).toBe(singletonBefore);

      await handle.rerender(createElement(DualMountHost, { showFirst: false }));
      expect(getWebDraftSafetyController(clientScope)).toBe(singletonBefore);
      expect(readWebArticleEmergencyDraft(clientScope, DOC_A)?.contentMarkdown).toBe("edited A");

      await act(async () => {
        harness!.window.dispatchEvent(new harness!.window.Event("pagehide"));
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(readWebArticleEmergencyDraft(clientScope, DOC_B)?.contentMarkdown).toBe("edited B");
      expect(singletonBefore.getEntityState(WEB_DRAFT_ENTITY_TYPES.article, DOC_B).status).toBe(
        "persisted",
      );
    } finally {
      clearWebArticleEmergencyDraft(clientScope, DOC_A);
      clearWebArticleEmergencyDraft(clientScope, DOC_B);
      await handle.unmount();
    }
  });

  it("disposes and replaces singletons on clearUserScopedLocalStorage", () => {
    harness = installWebDomHarness({ url: SCOPE_A, locale: "en-US" });
    const before = getWebDraftSafetyController(SCOPE_A);
    writeWebArticleEmergencyDraft(SCOPE_A, {
      documentId: DOC_A,
      baseVersion: 1,
      cleanMarkdown: "base",
      contentMarkdown: "unsynced",
      updatedAt: "2026-12-21T01:10:00.000Z",
    });

    clearUserScopedLocalStorage();
    const after = getWebDraftSafetyController(SCOPE_A);
    expect(after).not.toBe(before);
    expect(readWebArticleEmergencyDraft(SCOPE_A, DOC_A)).toBeNull();
  });

  it("isolates per-entity failedSync and keeps split-pane same-tick pagehide flushes synchronous", async () => {
    harness = installWebDomHarness({ url: SCOPE_A, locale: "en-US" });
    const keyA = `inkade:doc-emergency-draft:v1:${SCOPE_A}:${DOC_A}`;
    const keyB = `inkade:doc-emergency-draft:v1:${SCOPE_A}:${DOC_B}`;
    const storageProto = Object.getPrototypeOf(harness.window.localStorage) as Storage;
    const origSetItemDesc = Object.getOwnPropertyDescriptor(storageProto, "setItem");
    const origSetItem = origSetItemDesc?.value as ((key: string, value: string) => void) | undefined;
    let failingKey = keyA;
    Object.defineProperty(storageProto, "setItem", {
      configurable: true,
      value(this: Storage, key: string, value: string) {
        if (key === failingKey) {
          throw new Error("QuotaExceededError");
        }
        origSetItem?.call(this, key, value);
      },
    });
    const origWarn = console.warn;
    console.warn = () => undefined;

    try {
      const ctrl = getWebDraftSafetyController(SCOPE_A);
      // Stage both documents as dirty (debounced, not yet flushed) like split-pane editors.
      ctrl.markDirty({
        entityType: WEB_DRAFT_ENTITY_TYPES.article,
        entityId: DOC_A,
        payload: {
          kind: "article",
          draft: {
            documentId: DOC_A,
            baseVersion: 1,
            cleanMarkdown: "base A",
            contentMarkdown: "stale A",
            updatedAt: "2026-12-21T02:00:00.000Z",
          },
        },
      });
      ctrl.markDirty({
        entityType: WEB_DRAFT_ENTITY_TYPES.article,
        entityId: DOC_B,
        payload: {
          kind: "article",
          draft: {
            documentId: DOC_B,
            baseVersion: 1,
            cleanMarkdown: "base B",
            contentMarkdown: "stale B",
            updatedAt: "2026-12-21T02:00:00.000Z",
          },
        },
      });

      // Same-tick pagehide: A fails quota write, B succeeds with latest flushed markdown.
      const resA = flushWebArticleDraftOnSuspend(
        SCOPE_A,
        {
          documentId: DOC_A,
          baseVersion: 1,
          cleanMarkdown: "base A",
          contentMarkdown: "latest A",
          updatedAt: "2026-12-21T02:00:01.000Z",
        },
        "pagehide",
      );
      const resB = flushWebArticleDraftOnSuspend(
        SCOPE_A,
        {
          documentId: DOC_B,
          baseVersion: 1,
          cleanMarkdown: "base B",
          contentMarkdown: "latest B",
          updatedAt: "2026-12-21T02:00:02.000Z",
        },
        "pagehide",
      );

      expect(resA.failedSync).toBe(true);
      expect(resB.failedSync).toBe(false);
      // B must already be persisted synchronously BEFORE awaiting any microtask!
      expect(readWebArticleEmergencyDraft(SCOPE_A, DOC_B)?.contentMarkdown).toBe("latest B");

      await Promise.all([resA.promise, resB.promise]);

      // Reverse order: A succeeds while B fails quota write on the same tick.
      failingKey = keyB;
      const resA2 = flushWebArticleDraftOnSuspend(
        SCOPE_A,
        {
          documentId: DOC_A,
          baseVersion: 1,
          cleanMarkdown: "base A",
          contentMarkdown: "latest A2",
          updatedAt: "2026-12-21T02:00:03.000Z",
        },
        "pagehide",
      );
      const resB2 = flushWebArticleDraftOnSuspend(
        SCOPE_A,
        {
          documentId: DOC_B,
          baseVersion: 1,
          cleanMarkdown: "base B",
          contentMarkdown: "latest B2",
          updatedAt: "2026-12-21T02:00:04.000Z",
        },
        "pagehide",
      );

      expect(resA2.failedSync).toBe(false);
      expect(resB2.failedSync).toBe(true);
      expect(readWebArticleEmergencyDraft(SCOPE_A, DOC_A)?.contentMarkdown).toBe("latest A2");

      await Promise.all([resA2.promise, resB2.promise]);
    } finally {
      console.warn = origWarn;
      if (origSetItemDesc) Object.defineProperty(storageProto, "setItem", origSetItemDesc);
    }
  });

  it("persists consecutive same-tick article and outline emergency writes synchronously and returns accurate outcomes", async () => {
    harness = installWebDomHarness({ url: SCOPE_A, locale: "en-US" });

    const firstArticle = writeWebArticleEmergencyDraft(SCOPE_A, {
      documentId: DOC_A,
      baseVersion: 2,
      cleanMarkdown: "base",
      contentMarkdown: "article v1",
      updatedAt: "2026-12-21T02:10:00.000Z",
    });
    const secondArticle = writeWebArticleEmergencyDraft(SCOPE_A, {
      documentId: DOC_A,
      baseVersion: 2,
      cleanMarkdown: "base",
      contentMarkdown: "article v2",
      updatedAt: "2026-12-21T02:10:01.000Z",
    });

    expect(firstArticle).toBe(true);
    expect(secondArticle).toBe(true);
    expect(readWebArticleEmergencyDraft(SCOPE_A, DOC_A)?.contentMarkdown).toBe("article v2");

    const baseNode1 = makeTestNode({ id: asOutlineNodeId("nod_same_1"), documentId: DOC_B });
    const baseNode2 = makeTestNode({ id: asOutlineNodeId("nod_same_2"), documentId: DOC_B });
    const firstOutline = recordWebOutlineEmergencyOps(
      SCOPE_A,
      DOC_B,
      [{ op: "update", nodeId: baseNode1.id, contentMarkdown: "node 1 updated" }],
      [baseNode1, baseNode2],
    );
    const secondOutline = recordWebOutlineEmergencyOps(
      SCOPE_A,
      DOC_B,
      [{ op: "update", nodeId: baseNode2.id, contentMarkdown: "node 2 updated" }],
      [baseNode1, baseNode2],
    );

    expect(firstOutline).not.toBeNull();
    expect(secondOutline).not.toBeNull();
    expect(readWebOutlineEmergencyOps(SCOPE_A, DOC_B)?.operations).toHaveLength(2);

    await Promise.resolve();
    expect(readWebArticleEmergencyDraft(SCOPE_A, DOC_A)?.contentMarkdown).toBe("article v2");
    expect(readWebOutlineEmergencyOps(SCOPE_A, DOC_B)?.operations).toHaveLength(2);
  });

  it("rejects corrupted outline emergency operations entries instead of trusting unvalidated localStorage arrays", () => {
    harness = installWebDomHarness({ url: SCOPE_A, locale: "en-US" });
    const key = `inkade:outline-emergency-ops:v1:${SCOPE_A}:${DOC_A}`;
    harness.window.localStorage.setItem(
      key,
      JSON.stringify({
        documentId: DOC_A,
        operations: [{ op: "create", contentMarkdown: 12345 }],
        baseCreateCounts: {},
        updatedAt: "2026-12-21T02:20:00.000Z",
      }),
    );

    expect(readWebOutlineEmergencyOps(SCOPE_A, DOC_A)).toBeNull();
  });
});

import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, type DocumentAutosaveStatus, type DocumentRecord } from "@inkade/core";
import { SingleFlightSaveQueue } from "@inkade/client-runtime";
import type { ArticleEditorHandle } from "@inkade/editor";
import { useInkadeTranslation } from "@inkade/i18n";
import { act, createElement, StrictMode, useRef, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc } from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../../test-utils/render-with-app.tsx";
import {
  clearStoredEmergencyArticleDraft,
  readStoredEmergencyArticleDraft,
  writeStoredEmergencyArticleDraft,
} from "../shell/unload-draft-persistence.ts";
import {
  readConflictedEmergencyDraftMarker,
  writeConflictedEmergencyDraftMarker,
} from "./emergency-draft-markers.ts";
import {
  type DocumentConflictState,
  useDocumentSaveAndOutlineMutations,
} from "./useDocumentSaveAndOutlineMutations.ts";
import type { SavePayload } from "./document-autosave-flight.ts";
import {
  readRestorableConflictEmergencyDraft,
  useDocumentEmergencyDraftLifecycle,
} from "./useDocumentEmergencyDraftLifecycle.ts";
import { useDocumentReviewActions } from "./useDocumentUiAndShortcuts.ts";

const WORKSPACE_SCOPE = "http://localhost:3456";
const CONFLICT_MARKER_KEY = `inkade:doc-emergency-conflict:v1:${WORKSPACE_SCOPE}:doc_conflicted`;

const BASE_BODY = "base-line";
const LOCAL_BODY = "base-line-CONFLICT-TOKEN";
const REMOTE_BODY = "remote-line";

describe("useDocumentEmergencyDraftLifecycle conflicted unload recovery", () => {
  let harness: WebDomHarness | null = null;
  let firstHandle: RenderedAppHandle | null = null;
  let secondHandle: RenderedAppHandle | null = null;

  afterEach(async () => {
    await firstHandle?.unmount();
    await secondHandle?.unmount();
    firstHandle = null;
    secondHandle = null;
    clearStoredEmergencyArticleDraft(WORKSPACE_SCOPE, asDocumentId("doc_conflicted"));
    window.localStorage.removeItem(CONFLICT_MARKER_KEY);
    harness?.cleanup();
    harness = null;
  });

  it("persists a conflicted draft locally and restores it with the conflict UI instead of replaying a blind save", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_conflicted", locale: "en-US" });
    const patchCalls: string[] = [];
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === "PATCH") patchCalls.push(url);
      return Promise.resolve(new Response(JSON.stringify({ document: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }));
    });
    const queryClient = createTestQueryClient();
    const remoteDoc = makeTestDoc({
      id: asDocumentId("doc_conflicted"),
      version: 2,
      contentMarkdown: REMOTE_BODY,
      contentText: REMOTE_BODY,
    });
    const localDoc = makeTestDoc({
      id: asDocumentId("doc_conflicted"),
      version: 1,
      contentMarkdown: BASE_BODY,
      contentText: BASE_BODY,
    });

    function ConflictedHarness({ remount }: { readonly remount: boolean }) {
      const initialBody = remount ? REMOTE_BODY : LOCAL_BODY;
      const [draftMarkdown, setDraftMarkdown] = useState(initialBody);
      const [conflict, setConflict] = useState<DocumentConflictState | null>(
        remount ? null : { serverDoc: remoteDoc },
      );
      const [, setIsDirty] = useState(!remount);
      const [, setAutosaveStatus] = useState<DocumentAutosaveStatus>("idle");
      const latestDraftRef = useRef(initialBody);
      const lastCleanServerBodyRef = useRef<string | null>(remount ? REMOTE_BODY : BASE_BODY);
      const editorRef = useRef<ArticleEditorHandle | null>(
        makeArticleEditorHandle(
          () => latestDraftRef.current,
          () => latestDraftRef.current !== (remount ? REMOTE_BODY : BASE_BODY),
        ),
      );

      useDocumentEmergencyDraftLifecycle({
        cancelDebouncedAutosave: () => undefined,
        canonicalEditorBody: remount ? REMOTE_BODY : BASE_BODY,
        documentId: asDocumentId("doc_conflicted"),
        doc: remount ? remoteDoc : localDoc,
        draftMarkdown,
        editorRef,
        hasConflict: !remount,
        isDirty: !remount,
        isReadOnly: false,
        latestDraftRef,
        lastCleanServerBodyRef,
        saveMutation: { mutateAsync: () => Promise.resolve(remoteDoc) } as never,
        setAutosaveStatus,
        setConflict,
        setDraftMarkdown,
        setIsDirty,
      });

      return createElement(
        "div",
        {
          "data-conflict": conflict ? "true" : "false",
          "data-testid": "draft-body",
        },
        draftMarkdown,
      );
    }

    firstHandle = await renderWithApp(createElement(ConflictedHarness, { remount: false }), {
      client,
      container: harness.container,
      queryClient,
    });

    await act(async () => {
      harness!.window.dispatchEvent(new harness!.window.Event("pagehide"));
      await Promise.resolve();
    });

    expect(patchCalls).toEqual([]);
    expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, asDocumentId("doc_conflicted"))?.contentMarkdown).toBe(LOCAL_BODY);
    expect(window.localStorage.getItem(CONFLICT_MARKER_KEY)).not.toBeNull();

    await firstHandle.unmount();
    firstHandle = null;
    patchCalls.length = 0;

    secondHandle = await renderWithApp(createElement(ConflictedHarness, { remount: true }), {
      client,
      container: harness.container,
      queryClient: createTestQueryClient(),
    });

    await waitForCondition(() => {
      const el = harness!.container.querySelector('[data-testid="draft-body"]');
      return (
        el?.textContent === LOCAL_BODY &&
        el?.getAttribute("data-conflict") === "true" &&
        patchCalls.length === 0
      );
    }, { label: "conflicted emergency draft restored with conflict UI and no blind replay" });

    expect(patchCalls).toEqual([]);
    expect(
      harness.container.querySelector('[data-testid="draft-body"]')?.getAttribute("data-conflict"),
    ).toBe("true");
  });

  it("accepting the server after a conflicted reload clears both storage keys and never bounces back", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_conflicted", locale: "en-US" });
    const client = createTestInkadeClient();
    const queryClient = createTestQueryClient();
    const documentId = asDocumentId("doc_conflicted");
    const remoteDoc = makeTestDoc({
      id: documentId,
      version: 2,
      contentMarkdown: REMOTE_BODY,
      contentText: REMOTE_BODY,
    });
    const localDoc = makeTestDoc({
      id: documentId,
      version: 1,
      contentMarkdown: BASE_BODY,
      contentText: BASE_BODY,
    });
    writeStoredEmergencyArticleDraft(WORKSPACE_SCOPE, {
      documentId,
      baseVersion: 1,
      cleanMarkdown: BASE_BODY,
      contentMarkdown: LOCAL_BODY,
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    writeConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, {
      documentId,
      baseVersion: 1,
      serverDoc: remoteDoc,
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(readRestorableConflictEmergencyDraft(WORKSPACE_SCOPE, documentId)).not.toBeNull();

    function ConflictedReloadHarness({ restored }: { readonly restored: boolean }) {
      const [draftMarkdown, setDraftMarkdown] = useState(restored ? LOCAL_BODY : REMOTE_BODY);
      const [conflict, setConflict] = useState<DocumentConflictState | null>(
        restored ? { serverDoc: remoteDoc } : null,
      );
      const [, setIsDirty] = useState(restored);
      const [, setAutosaveStatus] = useState<DocumentAutosaveStatus>("idle");
      const latestDraftRef = useRef(restored ? LOCAL_BODY : REMOTE_BODY);
      const lastCleanServerBodyRef = useRef<string | null>(REMOTE_BODY);
      const editorRef = useRef<ArticleEditorHandle | null>(
        makeArticleEditorHandle(() => latestDraftRef.current, () => false),
      );
      const hasConflict = conflict !== null;
      const isDirty = draftMarkdown !== REMOTE_BODY;

      useDocumentEmergencyDraftLifecycle({
        cancelDebouncedAutosave: () => undefined,
        canonicalEditorBody: REMOTE_BODY,
        documentId,
        doc: remoteDoc,
        draftMarkdown,
        editorRef,
        hasConflict,
        isDirty,
        isReadOnly: false,
        latestDraftRef,
        lastCleanServerBodyRef,
        saveMutation: { mutateAsync: () => Promise.resolve(remoteDoc) } as never,
        setAutosaveStatus,
        setConflict,
        setDraftMarkdown,
        setIsDirty,
      });
      const { acceptServerConflict } = useDocumentReviewActions({
        doc: localDoc,
        conflict,
        workspaceScope: WORKSPACE_SCOPE,
        queryClient,
        t: ((key: string) => key) as never,
        latestDraftRef,
        pendingReviewCommentIds: [],
        saveMutate: () => undefined,
        resolveCommentMutate: () => undefined,
        setDraftMarkdown,
        setIsDirty,
        setConflict,
        setAutosaveStatus,
        setShowAgentDiff: () => undefined,
        setPendingReviewCommentIds: () => undefined,
      });

      return createElement(
        "div",
        null,
        createElement("button", { "data-testid": "accept-server", onClick: acceptServerConflict }, "Accept"),
        createElement(
          "div",
          { "data-conflict": hasConflict ? "true" : "false", "data-testid": "draft-body" },
          draftMarkdown,
        ),
      );
    }

    firstHandle = await renderWithApp(createElement(ConflictedReloadHarness, { restored: true }), {
      client,
      container: harness.container,
      queryClient,
    });
    await waitForCondition(() => harness!.container.querySelector('[data-testid="draft-body"]')?.textContent === LOCAL_BODY, {
      label: "conflicted emergency draft restored before accepting the server",
    });

    await act(async () => {
      harness!.container.querySelector<HTMLButtonElement>('[data-testid="accept-server"]')!.click();
      await Promise.resolve();
    });

    expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, documentId)).toBeNull();
    expect(readConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, documentId)).toBeNull();
    expect(harness.container.querySelector('[data-testid="draft-body"]')?.textContent).toBe(REMOTE_BODY);
    expect(harness.container.querySelector('[data-testid="draft-body"]')?.getAttribute("data-conflict")).toBe("false");

    await firstHandle.unmount();
    firstHandle = null;
    secondHandle = await renderWithApp(createElement(ConflictedReloadHarness, { restored: false }), {
      client,
      container: harness.container,
      queryClient: createTestQueryClient(),
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(harness.container.querySelector('[data-testid="draft-body"]')?.textContent).toBe(REMOTE_BODY);
    expect(harness.container.querySelector('[data-testid="draft-body"]')?.getAttribute("data-conflict")).toBe("false");
    expect(readRestorableConflictEmergencyDraft(WORKSPACE_SCOPE, documentId)).toBeNull();
  });

  it("reports failed pagehide draft flush as unsaved instead of saved, survives repeated sync throws, and recovers once storage succeeds", async () => {
    const docId = asDocumentId("doc_fail_flush");
    harness = installWebDomHarness({ url: WORKSPACE_SCOPE });
    clearStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docId);
    const baseDoc = makeTestDoc({
      id: docId,
      version: 1,
      contentMarkdown: "initial remote body",
      contentText: "initial remote body",
    });
    let allowKeepaliveOnline = false;
    const client = createTestInkadeClient(() =>
      allowKeepaliveOnline
        ? Promise.resolve(
            new Response(JSON.stringify({ document: baseDoc }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          )
        : Promise.reject(new TypeError("offline during unload")),
    );

    function FailingFlushHarness() {
      const [draftMarkdown, setDraftMarkdown] = useState("dirty local unsaved edits");
      const [isDirty, setIsDirty] = useState(true);
      const [autosaveStatus, setAutosaveStatus] = useState<DocumentAutosaveStatus>(
        "saved",
      );
      const [, setConflict] = useState<DocumentConflictState | null>(null);
      const latestDraftRef = useRef("dirty local unsaved edits");
      const lastCleanServerBodyRef = useRef<string | null>("initial remote body");
      const editorRef = useRef<ArticleEditorHandle | null>(
        makeArticleEditorHandle(
          () => latestDraftRef.current,
          () => latestDraftRef.current !== "initial remote body",
        ),
      );

      useDocumentEmergencyDraftLifecycle({
        cancelDebouncedAutosave: () => undefined,
        canonicalEditorBody: "initial remote body",
        documentId: docId,
        doc: baseDoc,
        draftMarkdown,
        editorRef,
        hasConflict: false,
        isDirty,
        isReadOnly: false,
        latestDraftRef,
        lastCleanServerBodyRef,
        saveMutation: { mutateAsync: () => Promise.resolve(baseDoc) } as never,
        setAutosaveStatus,
        setConflict,
        setDraftMarkdown,
        setIsDirty,
      });

      return createElement(
        "div",
        {
          "data-autosave": autosaveStatus,
          "data-dirty": isDirty ? "true" : "false",
          "data-testid": "fail-flush-state",
        },
        draftMarkdown,
      );
    }

    firstHandle = await renderWithApp(createElement(FailingFlushHarness), {
      client,
      container: harness.container,
      queryClient: createTestQueryClient(),
    });

    const storageProto = harness.window.Storage.prototype;
    const origSetItemDesc = Object.getOwnPropertyDescriptor(storageProto, "setItem");
    const origWarn = console.warn;
    let shouldFailStorage = true;
    const patchedSetItem = function patchedSetItem(this: Storage, key: string, value: string): void {
      if (shouldFailStorage && key.includes(docId)) {
        throw new Error("QuotaExceededError: emergency storage full");
      }
      if (origSetItemDesc) {
        Object.defineProperty(storageProto, "setItem", origSetItemDesc);
      }
      try {
        this.setItem(key, value);
      } finally {
        storageProto.setItem = patchedSetItem;
      }
    };
    storageProto.setItem = patchedSetItem;
    console.warn = () => undefined;

    try {
      // Even if online keepalive would succeed while local emergency storage fails, must stay unsaved!
      allowKeepaliveOnline = true;
      await act(async () => {
        harness!.window.dispatchEvent(new harness!.window.Event("pagehide"));
        harness!.window.dispatchEvent(new harness!.window.Event("pagehide"));
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

      const el = harness.container.querySelector('[data-testid="fail-flush-state"]');
      expect(el?.getAttribute("data-autosave")).toBe("unsaved");
      expect(el?.getAttribute("data-dirty")).toBe("true");
      expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docId)).toBeNull();

      // Recover local storage while network is offline -> emergency draft persists cleanly
      shouldFailStorage = false;
      allowKeepaliveOnline = false;
      await act(async () => {
        harness!.window.dispatchEvent(new harness!.window.Event("pagehide"));
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docId)?.contentMarkdown).toBe(
        "dirty local unsaved edits",
      );

      // Next online pageshow/pagehide ack clears dirty state and sets saved
      allowKeepaliveOnline = true;
      await act(async () => {
        harness!.window.dispatchEvent(new harness!.window.Event("pageshow"));
        harness!.window.dispatchEvent(new harness!.window.Event("pagehide"));
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(el?.getAttribute("data-autosave")).toBe("saved");
      expect(el?.getAttribute("data-dirty")).toBe("false");
    } finally {
      if (origSetItemDesc) {
        Object.defineProperty(storageProto, "setItem", origSetItemDesc);
      }
      console.warn = origWarn;
    }
  });

  it("[P0-3] survives React StrictMode double-mount without reusing a disposed DraftSafetyController on pagehide or visibilitychange", async () => {
    harness = installWebDomHarness({ url: WORKSPACE_SCOPE, locale: "en-US" });
    const client = createTestInkadeClient(() => Promise.reject(new TypeError("offline during unload")));
    const docId = asDocumentId("doc_strict_draft");
    const baseDoc = makeTestDoc({
      id: docId,
      version: 1,
      contentMarkdown: "initial server body",
    });

    const thrownErrors: unknown[] = [];
    const onWindowError = (ev: ErrorEvent) => {
      thrownErrors.push(ev.error ?? ev.message);
    };
    harness.window.addEventListener("error", onWindowError);

    function StrictHarness() {
      const [draftMarkdown, setDraftMarkdown] = useState("edited under StrictMode");
      const [isDirty, setIsDirty] = useState(true);
      const [, setAutosaveStatus] = useState<"idle" | "saved" | "saving" | "unsaved">("unsaved");
      const latestDraftRef = useRef("edited under StrictMode");
      const lastCleanServerBodyRef = useRef<string | null>("initial server body");
      const editorRef = useRef<ArticleEditorHandle | null>(
        makeArticleEditorHandle(
          () => latestDraftRef.current,
          () => latestDraftRef.current !== "initial server body",
        ),
      );

      useDocumentEmergencyDraftLifecycle({
        cancelDebouncedAutosave: () => undefined,
        canonicalEditorBody: "initial server body",
        conflictServerDoc: null,
        doc: baseDoc,
        documentId: docId,
        draftMarkdown,
        editorRef,
        hasConflict: false,
        isDirty,
        isReadOnly: false,
        latestDraftRef,
        lastCleanServerBodyRef,
        saveMutation: { mutateAsync: () => Promise.resolve(baseDoc) } as never,
        setAutosaveStatus,
        setConflict: () => undefined,
        setDraftMarkdown,
        setIsDirty,
      });

      return createElement("div", { "data-testid": "strict-draft-harness" }, draftMarkdown);
    }

    try {
      firstHandle = await renderWithApp(createElement(StrictMode, null, createElement(StrictHarness)), {
        client,
        container: harness.container,
        queryClient: createTestQueryClient(),
      });

      let visibilityState: DocumentVisibilityState = "hidden";
      Object.defineProperty(harness.window.document, "visibilityState", {
        configurable: true,
        get: () => visibilityState,
      });

      await act(async () => {
        harness!.window.dispatchEvent(new harness!.window.Event("pagehide"));
        harness!.window.document.dispatchEvent(new harness!.window.Event("visibilitychange"));
        await new Promise((resolve) => setTimeout(resolve, 25));
      });

      expect(thrownErrors).toEqual([]);
      expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docId)?.contentMarkdown).toBe(
        "edited under StrictMode",
      );
      visibilityState = "visible";
    } finally {
      harness.window.removeEventListener("error", onWindowError);
      clearStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docId);
    }
  });

  it("retains the emergency draft until replayEmergencyDraftOnline succeeds (failed replay keeps local copy)", async () => {
    harness = installWebDomHarness({ url: WORKSPACE_SCOPE, locale: "en-US" });
    const docId = asDocumentId("doc_replay_retain");
    const baseDoc = makeTestDoc({
      id: docId,
      version: 1,
      contentMarkdown: BASE_BODY,
      contentText: BASE_BODY,
    });
    const remoteLatest = makeTestDoc({
      id: docId,
      version: 1,
      contentMarkdown: BASE_BODY,
      contentText: BASE_BODY,
    });
    writeStoredEmergencyArticleDraft(WORKSPACE_SCOPE, {
      documentId: docId,
      baseVersion: 1,
      cleanMarkdown: BASE_BODY,
      contentMarkdown: LOCAL_BODY,
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith(`/api/v1/documents/${docId}`)) {
        return Promise.resolve(
          new Response(JSON.stringify({ document: remoteLatest }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });
    let saveAttempts = 0;

    function ReplayRetainHarness() {
      const [draftMarkdown, setDraftMarkdown] = useState(BASE_BODY);
      const [conflict, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setIsDirty] = useState(false);
      const [, setAutosaveStatus] = useState<DocumentAutosaveStatus>("idle");
      const latestDraftRef = useRef(BASE_BODY);
      const lastCleanServerBodyRef = useRef<string | null>(BASE_BODY);
      const editorRef = useRef<ArticleEditorHandle | null>(
        makeArticleEditorHandle(() => latestDraftRef.current, () => false),
      );

      useDocumentEmergencyDraftLifecycle({
        cancelDebouncedAutosave: () => undefined,
        canonicalEditorBody: BASE_BODY,
        doc: baseDoc,
        documentId: docId,
        draftMarkdown,
        editorRef,
        hasConflict: false,
        isDirty: false,
        isReadOnly: false,
        latestDraftRef,
        lastCleanServerBodyRef,
        saveMutation: {
          mutateAsync: () => {
            saveAttempts += 1;
            return Promise.reject(Object.assign(new Error("network lost"), { status: 0 }));
          },
        } as never,
        setAutosaveStatus,
        setConflict,
        setDraftMarkdown,
        setIsDirty,
      });

      return createElement(
        "div",
        { "data-conflict": conflict ? "true" : "false", "data-testid": "replay-retain-body" },
        draftMarkdown,
      );
    }

    try {
      firstHandle = await renderWithApp(createElement(ReplayRetainHarness), {
        client,
        container: harness.container,
        queryClient: createTestQueryClient(),
      });
      await waitForCondition(() => saveAttempts >= 1, { label: "failed emergency replay attempt" });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(saveAttempts).toBe(1);
      // The local emergency draft MUST still be on disk after the replay failure so a retry can use it.
      expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docId)?.contentMarkdown).toBe(LOCAL_BODY);
    } finally {
      clearStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docId);
    }
  });

  it("F-P2-18: surfaces conflict and retains draft without blind save when remote version diverged", async () => {
    harness = installWebDomHarness({ url: WORKSPACE_SCOPE, locale: "en-US" });
    const docId = asDocumentId("doc_replay_diverged_v2");
    const baseDoc = makeTestDoc({
      id: docId,
      version: 1,
      contentMarkdown: BASE_BODY,
      contentText: BASE_BODY,
    });
    const remoteLatest = makeTestDoc({
      id: docId,
      version: 2,
      contentMarkdown: REMOTE_BODY,
      contentText: REMOTE_BODY,
    });
    writeStoredEmergencyArticleDraft(WORKSPACE_SCOPE, {
      documentId: docId,
      baseVersion: 1,
      cleanMarkdown: BASE_BODY,
      contentMarkdown: LOCAL_BODY,
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith(`/api/v1/documents/${docId}`)) {
        return Promise.resolve(
          new Response(JSON.stringify({ document: remoteLatest }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });
    let saveAttempts = 0;

    function DivergedHarness() {
      const [draftMarkdown, setDraftMarkdown] = useState(BASE_BODY);
      const [conflict, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setIsDirty] = useState(false);
      const [, setAutosaveStatus] = useState<DocumentAutosaveStatus>("idle");
      const latestDraftRef = useRef(BASE_BODY);
      const lastCleanServerBodyRef = useRef<string | null>(BASE_BODY);
      const editorRef = useRef<ArticleEditorHandle | null>(
        makeArticleEditorHandle(() => latestDraftRef.current, () => false),
      );
      useDocumentEmergencyDraftLifecycle({
        cancelDebouncedAutosave: () => undefined,
        canonicalEditorBody: BASE_BODY,
        doc: baseDoc,
        documentId: docId,
        draftMarkdown,
        editorRef,
        hasConflict: Boolean(conflict),
        isDirty: false,
        isReadOnly: false,
        latestDraftRef,
        lastCleanServerBodyRef,
        saveMutation: {
          mutateAsync: () => {
            saveAttempts += 1;
            return Promise.reject(new Error("must not blind-save"));
          },
        } as never,
        setAutosaveStatus,
        setConflict,
        setDraftMarkdown,
        setIsDirty,
      });
      return createElement(
        "div",
        { "data-conflict": conflict ? "true" : "false", "data-testid": "diverged-body" },
        draftMarkdown,
      );
    }

    try {
      firstHandle = await renderWithApp(createElement(DivergedHarness), {
        client,
        container: harness.container,
        queryClient: createTestQueryClient(),
      });
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="diverged-body"]')?.getAttribute("data-conflict") === "true",
        { label: "conflict UI raised on diverged v2 remote" },
      );
      expect(saveAttempts).toBe(0);
      expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docId)?.contentMarkdown).toBe(LOCAL_BODY);
    } finally {
      clearStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docId);
    }
  });
});

function makeArticleEditorHandle(
  getMarkdown: () => string,
  hasPendingChanges: () => boolean,
): ArticleEditorHandle {
  return {
    focusStart: () => undefined,
    focusEnd: () => undefined,
    flushMarkdown: getMarkdown,
    hasPendingChanges,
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
  };
}

describe("useDocumentEmergencyDraftLifecycle 400ms persistence, isolation, and departing flush", () => {
  let harness: WebDomHarness | null = null;
  let handle: RenderedAppHandle | null = null;
  const cleanedDocIds: ReturnType<typeof asDocumentId>[] = [];

  afterEach(async () => {
    await handle?.unmount();
    handle = null;
    for (const id of cleanedDocIds.splice(0)) {
      clearStoredEmergencyArticleDraft(WORKSPACE_SCOPE, id);
      window.localStorage.removeItem(`inkade:doc-emergency-conflict:v1:${WORKSPACE_SCOPE}:${id}`);
    }
    harness?.cleanup();
    harness = null;
  });

  it("never deletes a pre-existing crash draft on clean mount", async () => {
    const docId = asDocumentId("doc_clean_mount_keep");
    cleanedDocIds.push(docId);
    harness = installWebDomHarness({ url: WORKSPACE_SCOPE, locale: "en-US" });
    Object.defineProperty(harness.window.navigator, "onLine", { value: false, configurable: true });
    Object.defineProperty(globalThis.navigator, "onLine", { value: false, configurable: true });
    const baseDoc = makeTestDoc({
      id: docId,
      version: 1,
      contentMarkdown: BASE_BODY,
      contentText: BASE_BODY,
    });
    writeStoredEmergencyArticleDraft(WORKSPACE_SCOPE, {
      documentId: docId,
      baseVersion: 1,
      cleanMarkdown: BASE_BODY,
      contentMarkdown: "prior crash draft",
      updatedAt: "2026-12-19T01:00:00.000Z",
      sessionId: "prior-session",
      mountEpoch: 1,
    });
    const client = createTestInkadeClient();

    function CleanMountHarness() {
      const { t } = useInkadeTranslation();
      const [draftMarkdown, setDraftMarkdown] = useState(BASE_BODY);
      const [isDirty, setIsDirty] = useState(false);
      const [, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setAutosaveStatus] = useState<DocumentAutosaveStatus>("idle");
      const latestDraftRef = useRef(BASE_BODY);
      const lastCleanServerBodyRef = useRef<string | null>(BASE_BODY);
      const editorRef = useRef<ArticleEditorHandle | null>(
        makeArticleEditorHandle(() => latestDraftRef.current, () => false),
      );
      const { saveMutation } = useDocumentSaveAndOutlineMutations({
        t,
        documentId: docId,
        doc: baseDoc,
        splitDocId: null,
        latestDraftRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
      });

      useDocumentEmergencyDraftLifecycle({
        cancelDebouncedAutosave: () => undefined,
        canonicalEditorBody: BASE_BODY,
        doc: baseDoc,
        documentId: docId,
        draftMarkdown,
        editorRef,
        hasConflict: false,
        isDirty,
        isReadOnly: false,
        latestDraftRef,
        lastCleanServerBodyRef,
        saveMutation,
        setAutosaveStatus,
        setConflict,
        setDraftMarkdown,
        setIsDirty,
      });
      return createElement("div", { "data-testid": "clean-mount-draft" }, draftMarkdown);
    }

    try {
      handle = await renderWithApp(createElement(CleanMountHarness), {
        client,
        container: harness.container,
        queryClient: createTestQueryClient(),
      });
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docId)?.contentMarkdown).toBe(
        "prior crash draft",
      );
    } finally {
      Object.defineProperty(harness.window.navigator, "onLine", { value: true, configurable: true });
      Object.defineProperty(globalThis.navigator, "onLine", { value: true, configurable: true });
    }
  });

  it("debounces dirty draftMarkdown at 400ms with session metadata and ignores live doc-ref refreshes", async () => {
    const docId = asDocumentId("doc_live_refresh_guard");
    cleanedDocIds.push(docId);
    harness = installWebDomHarness({ url: WORKSPACE_SCOPE, locale: "en-US" });
    let patchCalls = 0;
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === "PATCH" || url.endsWith(`/api/v1/documents/${docId}`)) {
        patchCalls += 1;
      }
      return Promise.resolve(new Response(JSON.stringify({ document: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }));
    });
    const docV1 = makeTestDoc({
      id: docId,
      version: 1,
      contentMarkdown: BASE_BODY,
      contentText: BASE_BODY,
    });
    const docV2 = makeTestDoc({
      id: docId,
      version: 2,
      title: "Metadata refreshed",
      contentMarkdown: BASE_BODY,
      contentText: BASE_BODY,
    });

    function LiveTypingHarness({ docVersion }: { readonly docVersion: typeof docV1 }) {
      const { t } = useInkadeTranslation();
      const [draftMarkdown, setDraftMarkdown] = useState("typed live edit");
      const [isDirty, setIsDirty] = useState(true);
      const [, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setAutosaveStatus] = useState<DocumentAutosaveStatus>("unsaved");
      const latestDraftRef = useRef("typed live edit");
      const lastCleanServerBodyRef = useRef<string | null>(BASE_BODY);
      const editorRef = useRef<ArticleEditorHandle | null>(
        makeArticleEditorHandle(() => latestDraftRef.current, () => true),
      );
      const { saveMutation } = useDocumentSaveAndOutlineMutations({
        t,
        documentId: docId,
        doc: docVersion,
        splitDocId: null,
        latestDraftRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
      });

      useDocumentEmergencyDraftLifecycle({
        cancelDebouncedAutosave: () => undefined,
        canonicalEditorBody: BASE_BODY,
        doc: docVersion,
        documentId: docId,
        draftMarkdown,
        editorRef,
        hasConflict: false,
        isDirty,
        isReadOnly: false,
        latestDraftRef,
        lastCleanServerBodyRef,
        saveMutation,
        setAutosaveStatus,
        setConflict,
        setDraftMarkdown,
        setIsDirty,
      });
      return createElement("div", { "data-testid": "live-draft" }, draftMarkdown);
    }

    handle = await renderWithApp(createElement(LiveTypingHarness, { docVersion: docV1 }), {
      client,
      container: harness.container,
      queryClient: createTestQueryClient(),
    });

    expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docId)).toBeNull();
    await waitForCondition(
      () => readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docId)?.contentMarkdown === "typed live edit",
      { label: "400ms debounced emergency draft persisted", timeoutMs: 2_000 },
    );
    const persisted = readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docId);
    expect(persisted?.sessionId).toBeTruthy();
    expect(typeof persisted?.mountEpoch).toBe("number");

    await handle.rerender(createElement(LiveTypingHarness, { docVersion: docV2 }));
    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(patchCalls).toBe(0);
    expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docId)?.contentMarkdown).toBe(
      "typed live edit",
    );
  });

  it("throttles repeated edits on payloads larger than 200KB while persisting the trailing draft", async () => {
    const docId = asDocumentId("doc_large_throttle");
    cleanedDocIds.push(docId);
    harness = installWebDomHarness({ url: WORKSPACE_SCOPE, locale: "en-US" });
    const client = createTestInkadeClient();
    const largeBase = "a".repeat(210_000);
    const doc = makeTestDoc({
      id: docId,
      version: 1,
      contentMarkdown: largeBase,
      contentText: largeBase,
    });
    const writes: string[] = [];
    const storageProto = harness.window.Storage.prototype;
    const origSetItem = Object.getOwnPropertyDescriptor(storageProto, "setItem");
    const wrappedSetItem = function wrappedSetItem(this: Storage, key: string, value: string): void {
      if (key.includes(docId)) writes.push(value);
      if (origSetItem) Object.defineProperty(storageProto, "setItem", origSetItem);
      try {
        this.setItem(key, value);
      } finally {
        storageProto.setItem = wrappedSetItem;
      }
    };
    storageProto.setItem = wrappedSetItem;

    function LargeHarness({ body }: { readonly body: string }) {
      const { t } = useInkadeTranslation();
      const [draftMarkdown, setDraftMarkdown] = useState(body);
      const [prevBody, setPrevBody] = useState(body);
      const [isDirty, setIsDirty] = useState(true);
      const [, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setAutosaveStatus] = useState<DocumentAutosaveStatus>("unsaved");
      const latestDraftRef = useRef(body);
      const lastCleanServerBodyRef = useRef<string | null>(largeBase);
      const editorRef = useRef<ArticleEditorHandle | null>(
        makeArticleEditorHandle(() => latestDraftRef.current, () => true),
      );
      if (prevBody !== body) {
        setPrevBody(body);
        setDraftMarkdown(body);
      }
      const { saveMutation } = useDocumentSaveAndOutlineMutations({
        t,
        documentId: docId,
        doc,
        splitDocId: null,
        latestDraftRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
      });

      useDocumentEmergencyDraftLifecycle({
        cancelDebouncedAutosave: () => undefined,
        canonicalEditorBody: largeBase,
        doc,
        documentId: docId,
        draftMarkdown,
        editorRef,
        hasConflict: false,
        isDirty,
        isReadOnly: false,
        latestDraftRef,
        lastCleanServerBodyRef,
        saveMutation,
        setAutosaveStatus,
        setConflict,
        setDraftMarkdown,
        setIsDirty,
      });
      return createElement("div", { "data-testid": "large-draft" }, String(draftMarkdown.length));
    }

    try {
      const edit1 = `${largeBase}-1`;
      const edit2 = `${largeBase}-2`;
      const edit3 = `${largeBase}-3`;
      handle = await renderWithApp(createElement(LargeHarness, { body: edit1 }), {
        client,
        container: harness.container,
        queryClient: createTestQueryClient(),
      });
      await waitForCondition(() => writes.length === 1, {
        label: "initial >200KB debounced write",
        timeoutMs: 2_000,
      });

      await handle.rerender(createElement(LargeHarness, { body: edit2 }));
      await new Promise((resolve) => setTimeout(resolve, 450));
      await handle.rerender(createElement(LargeHarness, { body: edit3 }));
      await new Promise((resolve) => setTimeout(resolve, 450));

      expect(writes.length).toBe(1);
      await waitForCondition(
        () => readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docId)?.contentMarkdown.endsWith("-3") === true,
        { label: "throttled trailing >200KB edit flushed", timeoutMs: 3_000 },
      );
      expect(writes.length).toBe(2);
    } finally {
      if (origSetItem) Object.defineProperty(storageProto, "setItem", origSetItem);
    }
  });

  it("recovers a legacy draft lacking sessionId strictly once across StrictMode double-mount", async () => {
    const docId = asDocumentId("doc_legacy_strict_replay");
    cleanedDocIds.push(docId);
    harness = installWebDomHarness({ url: WORKSPACE_SCOPE, locale: "en-US" });
    const legacyKey = `inkade:doc-emergency-draft:v1:${WORKSPACE_SCOPE}:${docId}`;
    window.localStorage.setItem(
      legacyKey,
      JSON.stringify({
        documentId: docId,
        baseVersion: 1,
        cleanMarkdown: BASE_BODY,
        contentMarkdown: "legacy crash edit",
        updatedAt: "2026-12-19T00:00:00.000Z",
      }),
    );

    const baseDoc = makeTestDoc({
      id: docId,
      version: 1,
      contentMarkdown: BASE_BODY,
      contentText: BASE_BODY,
    });
    let patchCalls = 0;
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === "PATCH" && url.includes(`/api/v1/documents/${docId}`)) {
        patchCalls += 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              document: {
                ...baseDoc,
                version: 2,
                contentMarkdown: "legacy crash edit",
                contentText: "legacy crash edit",
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ document: baseDoc }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    function LegacyReplayHarness() {
      const { t } = useInkadeTranslation();
      const [draftMarkdown, setDraftMarkdown] = useState(BASE_BODY);
      const [isDirty, setIsDirty] = useState(false);
      const [, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setAutosaveStatus] = useState<DocumentAutosaveStatus>("idle");
      const latestDraftRef = useRef(BASE_BODY);
      const lastCleanServerBodyRef = useRef<string | null>(BASE_BODY);
      const editorRef = useRef<ArticleEditorHandle | null>(
        makeArticleEditorHandle(() => latestDraftRef.current, () => false),
      );
      const { saveMutation } = useDocumentSaveAndOutlineMutations({
        t,
        documentId: docId,
        doc: baseDoc,
        splitDocId: null,
        latestDraftRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
      });

      useDocumentEmergencyDraftLifecycle({
        cancelDebouncedAutosave: () => undefined,
        canonicalEditorBody: BASE_BODY,
        doc: baseDoc,
        documentId: docId,
        draftMarkdown,
        editorRef,
        hasConflict: false,
        isDirty,
        isReadOnly: false,
        latestDraftRef,
        lastCleanServerBodyRef,
        saveMutation,
        setAutosaveStatus,
        setConflict,
        setDraftMarkdown,
        setIsDirty,
      });
      return createElement("div", { "data-testid": "legacy-replay" }, draftMarkdown);
    }

    handle = await renderWithApp(createElement(StrictMode, null, createElement(LegacyReplayHarness)), {
      client,
      container: harness.container,
      queryClient: createTestQueryClient(),
    });

    await waitForCondition(
      () => patchCalls === 1 && readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docId) === null,
      { label: "legacy draft replayed once and cleared under StrictMode", timeoutMs: 2_000 },
    );
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(patchCalls).toBe(1);
  });

  it("writes departing snapshot synchronously on same-instance document switch and unmount", async () => {
    const docAId = asDocumentId("doc_depart_a");
    const docBId = asDocumentId("doc_depart_b");
    cleanedDocIds.push(docAId, docBId);
    harness = installWebDomHarness({ url: WORKSPACE_SCOPE, locale: "en-US" });
    const client = createTestInkadeClient();
    const docA = makeTestDoc({
      id: docAId,
      version: 1,
      contentMarkdown: "clean A",
      contentText: "clean A",
    });
    const docB = makeTestDoc({
      id: docBId,
      version: 1,
      contentMarkdown: "clean B",
      contentText: "clean B",
    });
    let liveEditorMarkdown = "dirty A";

    function SwitchHarness({
      doc,
      draftBody,
      dirty,
    }: {
      readonly doc: typeof docA;
      readonly draftBody: string;
      readonly dirty: boolean;
    }) {
      const { t } = useInkadeTranslation();
      const [, setDraftMarkdown] = useState(draftBody);
      const [, setIsDirty] = useState(dirty);
      const [, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setAutosaveStatus] = useState<DocumentAutosaveStatus>("idle");
      const latestDraftRef = useRef(draftBody);
      const lastCleanServerBodyRef = useRef<string | null>(doc.contentMarkdown);
      const editorRef = useRef<ArticleEditorHandle | null>(
        makeArticleEditorHandle(() => liveEditorMarkdown, () => liveEditorMarkdown !== doc.contentMarkdown),
      );
      const { saveMutation } = useDocumentSaveAndOutlineMutations({
        t,
        documentId: doc.id,
        doc,
        splitDocId: null,
        latestDraftRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
      });

      useDocumentEmergencyDraftLifecycle({
        cancelDebouncedAutosave: () => undefined,
        canonicalEditorBody: doc.contentMarkdown,
        doc,
        documentId: doc.id,
        draftMarkdown: draftBody,
        editorRef,
        hasConflict: false,
        isDirty: dirty,
        isReadOnly: false,
        latestDraftRef,
        lastCleanServerBodyRef,
        saveMutation,
        setAutosaveStatus,
        setConflict,
        setDraftMarkdown,
        setIsDirty,
      });
      return createElement("div", { "data-testid": "switch-harness" }, doc.id);
    }

    handle = await renderWithApp(
      createElement(SwitchHarness, { doc: docA, draftBody: "dirty A", dirty: true }),
      { client, container: harness.container, queryClient: createTestQueryClient() },
    );

    // Swap live editor markdown to docB on the exact switch tick; docA must still save "dirty A".
    liveEditorMarkdown = "clean B";
    await handle.rerender(
      createElement(SwitchHarness, { doc: docB, draftBody: "clean B", dirty: false }),
    );
    const savedA = readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docAId);
    expect(savedA?.contentMarkdown).toBe("dirty A");
    expect(savedA?.sessionId).toBeTruthy();
    expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docBId)).toBeNull();

    // Unmount with an unserialized keystroke only visible via editorRef.flushMarkdown().
    liveEditorMarkdown = "unserialized B edit";
    await handle.unmount();
    handle = null;
    expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docBId)?.contentMarkdown).toBe(
      "unserialized B edit",
    );
  });
});

describe("useDocumentEmergencyDraftLifecycle single-flight recovery queue", () => {
  let harness: WebDomHarness | null = null;
  let handle: RenderedAppHandle | null = null;
  const cleanedDocIds: ReturnType<typeof asDocumentId>[] = [];

  afterEach(async () => {
    await handle?.unmount();
    handle = null;
    for (const id of cleanedDocIds.splice(0)) {
      clearStoredEmergencyArticleDraft(WORKSPACE_SCOPE, id);
      window.localStorage.removeItem(`inkade:doc-emergency-conflict:v1:${WORKSPACE_SCOPE}:${id}`);
    }
    harness?.cleanup();
    harness = null;
  });

  it("serializes emergency recovery behind an in-flight autosave and never fires parallel writes", async () => {
    const docId = asDocumentId("doc_emg_single_flight");
    cleanedDocIds.push(docId);
    harness = installWebDomHarness({ url: WORKSPACE_SCOPE, locale: "en-US" });
    const baseDoc = makeTestDoc({
      id: docId,
      version: 1,
      contentMarkdown: "base body",
      contentText: "base body",
    });
    writeStoredEmergencyArticleDraft(WORKSPACE_SCOPE, {
      documentId: docId,
      baseVersion: 1,
      cleanMarkdown: "base body",
      contentMarkdown: "emergency body",
      updatedAt: "2026-12-20T00:00:00.000Z",
      sessionId: "prior-crash-session",
      mountEpoch: 1,
    });

    const events: string[] = [];
    let activeWrites = 0;
    let maxConcurrentWrites = 0;
    let releaseAutosave!: (doc: DocumentRecord) => void;
    const autosaveGate = new Promise<DocumentRecord>((resolve) => {
      releaseAutosave = resolve;
    });
    let releaseEmergency!: (doc: DocumentRecord) => void;
    const emergencyGate = new Promise<DocumentRecord>((resolve) => {
      releaseEmergency = resolve;
    });

    const sharedQueue = new SingleFlightSaveQueue<SavePayload, DocumentRecord, ReturnType<typeof asDocumentId>>({
      initialKey: docId,
      isEquivalent: (current, pending) => current.markdown === pending.markdown,
      execute: (payload) => {
        activeWrites += 1;
        maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites);
        events.push(`start:${payload.markdown}`);
        const gate = payload.markdown === "autosave-1" ? autosaveGate : emergencyGate;
        return gate.finally(() => {
          activeWrites -= 1;
          events.push(`end:${payload.markdown}`);
        });
      },
    });
    const enqueueShared = (payload: SavePayload) => sharedQueue.enqueue(payload);

    // Start an in-flight autosave before the emergency draft recovery effect runs.
    const autosavePromise = enqueueShared({
      targetDocId: docId,
      markdown: "autosave-1",
      expectedVersion: 1,
      silent: true,
    });

    const client = createTestInkadeClient(() =>
      Promise.resolve(
        new Response(JSON.stringify({ document: baseDoc }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );

    function SerializedRecoveryHarness() {
      const [draftMarkdown, setDraftMarkdown] = useState("base body");
      const [isDirty, setIsDirty] = useState(false);
      const [, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setAutosaveStatus] = useState<DocumentAutosaveStatus>("idle");
      const latestDraftRef = useRef("base body");
      const lastCleanServerBodyRef = useRef<string | null>("base body");
      const editorRef = useRef<ArticleEditorHandle | null>(
        makeArticleEditorHandle(() => latestDraftRef.current, () => false),
      );

      useDocumentEmergencyDraftLifecycle({
        cancelDebouncedAutosave: () => undefined,
        canonicalEditorBody: "base body",
        doc: baseDoc,
        documentId: docId,
        draftMarkdown,
        editorRef,
        hasConflict: false,
        isDirty,
        isReadOnly: false,
        latestDraftRef,
        lastCleanServerBodyRef,
        saveMutation: { mutateAsync: () => Promise.reject(new Error("must not bypass queue")) } as never,
        enqueueSingleFlightSave: enqueueShared,
        setAutosaveStatus,
        setConflict,
        setDraftMarkdown,
        setIsDirty,
      });

      return createElement("div", { "data-testid": "serialized-recovery" }, draftMarkdown);
    }

    handle = await renderWithApp(createElement(SerializedRecoveryHarness), {
      client,
      container: harness.container,
      queryClient: createTestQueryClient(),
    });

    await waitForCondition(() => sharedQueue.getState().hasPending, {
      label: "emergency recovery queued behind in-flight autosave",
    });
    expect(maxConcurrentWrites).toBe(1);
    expect(events).toEqual(["start:autosave-1"]);

    await act(async () => {
      releaseAutosave(makeTestDoc({ id: docId, version: 2, contentMarkdown: "autosave-1" }));
      await Promise.resolve();
    });
    await waitForCondition(() => events.includes("start:emergency body"), {
      label: "emergency recovery started after autosave settled",
    });
    expect(maxConcurrentWrites).toBe(1);
    expect(events).toEqual(["start:autosave-1", "end:autosave-1", "start:emergency body"]);

    await act(async () => {
      releaseEmergency(makeTestDoc({ id: docId, version: 3, contentMarkdown: "emergency body" }));
      await autosavePromise;
    });
    await waitForCondition(() => readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docId) === null, {
      label: "emergency draft cleared after serialized queue settlement",
    });
  });

  it("does not clear emergency draft when a concurrent dirty edit drifts latestDraftRef before settlement", async () => {
    const docId = asDocumentId("doc_emg_drift_keep");
    cleanedDocIds.push(docId);
    harness = installWebDomHarness({ url: WORKSPACE_SCOPE, locale: "en-US" });
    const baseDoc = makeTestDoc({
      id: docId,
      version: 1,
      contentMarkdown: "base body",
      contentText: "base body",
    });
    writeStoredEmergencyArticleDraft(WORKSPACE_SCOPE, {
      documentId: docId,
      baseVersion: 1,
      cleanMarkdown: "base body",
      contentMarkdown: "emergency body",
      updatedAt: "2026-12-20T00:01:00.000Z",
      sessionId: "prior-drift-session",
      mountEpoch: 1,
    });

    let releaseEmergency!: (doc: DocumentRecord) => void;
    const emergencyGate = new Promise<DocumentRecord>((resolve) => {
      releaseEmergency = resolve;
    });
    let emergencyStarted = false;
    const sharedQueue = new SingleFlightSaveQueue<SavePayload, DocumentRecord, ReturnType<typeof asDocumentId>>({
      initialKey: docId,
      execute: () => {
        emergencyStarted = true;
        return emergencyGate;
      },
    });
    const enqueueShared = (payload: SavePayload) => sharedQueue.enqueue(payload);
    let latestDraftRefHandle!: React.MutableRefObject<string>;

    const client = createTestInkadeClient(() =>
      Promise.resolve(
        new Response(JSON.stringify({ document: baseDoc }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );

    function DriftHarness() {
      const [draftMarkdown, setDraftMarkdown] = useState("base body");
      const [isDirty, setIsDirty] = useState(false);
      const [, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setAutosaveStatus] = useState<DocumentAutosaveStatus>("idle");
      const latestDraftRef = useRef("base body");
      const lastCleanServerBodyRef = useRef<string | null>("base body");
      const editorRef = useRef<ArticleEditorHandle | null>(
        makeArticleEditorHandle(() => latestDraftRef.current, () => false),
      );
      latestDraftRefHandle = latestDraftRef;

      useDocumentEmergencyDraftLifecycle({
        cancelDebouncedAutosave: () => undefined,
        canonicalEditorBody: "base body",
        doc: baseDoc,
        documentId: docId,
        draftMarkdown,
        editorRef,
        hasConflict: false,
        isDirty,
        isReadOnly: false,
        latestDraftRef,
        lastCleanServerBodyRef,
        saveMutation: { mutateAsync: () => Promise.reject(new Error("must not bypass queue")) } as never,
        enqueueSingleFlightSave: enqueueShared,
        setAutosaveStatus,
        setConflict,
        setDraftMarkdown,
        setIsDirty,
      });

      return createElement("div", { "data-testid": "drift-recovery" }, draftMarkdown);
    }

    handle = await renderWithApp(createElement(DriftHarness), {
      client,
      container: harness.container,
      queryClient: createTestQueryClient(),
    });

    await waitForCondition(() => emergencyStarted, {
      label: "emergency replay started through shared queue",
    });

    // Simulate a newer dirty keystroke arriving while the recovery write is still in flight.
    latestDraftRefHandle.current = "newer concurrent dirty edit";
    await act(async () => {
      releaseEmergency(makeTestDoc({ id: docId, version: 2, contentMarkdown: "emergency body" }));
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, docId)?.contentMarkdown).toBe(
      "emergency body",
    );
  });
});

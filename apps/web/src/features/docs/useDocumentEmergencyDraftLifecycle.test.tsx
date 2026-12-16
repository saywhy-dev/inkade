import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId } from "@inkade/core";
import type { ArticleEditorHandle } from "@inkade/editor";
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
import type { DocumentConflictState } from "./useDocumentSaveAndOutlineMutations.ts";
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
      const [, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "unsaved">("idle");
      const latestDraftRef = useRef(initialBody);
      const lastCleanServerBodyRef = useRef<string | null>(remount ? REMOTE_BODY : BASE_BODY);
      const editorRef = useRef<ArticleEditorHandle | null>({
        focusStart: () => undefined,
        focusEnd: () => undefined,
        flushMarkdown: () => latestDraftRef.current,
        hasPendingChanges: () => latestDraftRef.current !== (remount ? REMOTE_BODY : BASE_BODY),
        getMode: () => "rich",
        setMode: () => undefined,
        toggleToolbar: () => undefined,
      } as never);

      useDocumentEmergencyDraftLifecycle({
        cancelDebouncedAutosave: () => undefined,
        canonicalEditorBody: remount ? REMOTE_BODY : BASE_BODY,
        documentId: asDocumentId("doc_conflicted"),
        doc: remount ? remoteDoc : localDoc,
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
      const [, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "unsaved">("idle");
      const latestDraftRef = useRef(restored ? LOCAL_BODY : REMOTE_BODY);
      const lastCleanServerBodyRef = useRef<string | null>(REMOTE_BODY);
      const editorRef = useRef<ArticleEditorHandle | null>({
        focusStart: () => undefined,
        focusEnd: () => undefined,
        flushMarkdown: () => latestDraftRef.current,
        hasPendingChanges: () => false,
        getMode: () => "rich",
        setMode: () => undefined,
        toggleToolbar: () => undefined,
      } as never);
      const hasConflict = conflict !== null;
      const isDirty = draftMarkdown !== REMOTE_BODY;

      useDocumentEmergencyDraftLifecycle({
        cancelDebouncedAutosave: () => undefined,
        canonicalEditorBody: REMOTE_BODY,
        documentId,
        doc: remoteDoc,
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
      const [autosaveStatus, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "unsaved">(
        "saved",
      );
      const [, setConflict] = useState<DocumentConflictState | null>(null);
      const latestDraftRef = useRef("dirty local unsaved edits");
      const lastCleanServerBodyRef = useRef<string | null>("initial remote body");
      const editorRef = useRef<ArticleEditorHandle | null>({
        focusStart: () => undefined,
        focusEnd: () => undefined,
        flushMarkdown: () => latestDraftRef.current,
        hasPendingChanges: () => latestDraftRef.current !== "initial remote body",
        getMode: () => "rich",
        setMode: () => undefined,
        toggleToolbar: () => undefined,
      } as never);

      useDocumentEmergencyDraftLifecycle({
        cancelDebouncedAutosave: () => undefined,
        canonicalEditorBody: "initial remote body",
        documentId: docId,
        doc: baseDoc,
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
      const editorRef = useRef<ArticleEditorHandle | null>({
        focusStart: () => undefined,
        focusEnd: () => undefined,
        flushMarkdown: () => latestDraftRef.current,
        hasPendingChanges: () => latestDraftRef.current !== "initial server body",
        getMode: () => "rich",
        setMode: () => undefined,
        toggleToolbar: () => undefined,
      } as never);

      useDocumentEmergencyDraftLifecycle({
        cancelDebouncedAutosave: () => undefined,
        canonicalEditorBody: "initial server body",
        conflictServerDoc: null,
        doc: baseDoc,
        documentId: docId,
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

    function ReplayRetainHarness() {
      const [draftMarkdown, setDraftMarkdown] = useState(BASE_BODY);
      const [conflict, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setIsDirty] = useState(false);
      const [, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "unsaved">("idle");
      const latestDraftRef = useRef(BASE_BODY);
      const lastCleanServerBodyRef = useRef<string | null>(BASE_BODY);
      const editorRef = useRef<ArticleEditorHandle | null>({
        focusStart: () => undefined,
        focusEnd: () => undefined,
        flushMarkdown: () => latestDraftRef.current,
        hasPendingChanges: () => false,
        getMode: () => "rich",
        setMode: () => undefined,
        toggleToolbar: () => undefined,
      } as never);

      useDocumentEmergencyDraftLifecycle({
        cancelDebouncedAutosave: () => undefined,
        canonicalEditorBody: BASE_BODY,
        doc: baseDoc,
        documentId: docId,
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
});

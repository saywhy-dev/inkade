import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId } from "@inkade/core";
import type { ArticleEditorHandle } from "@inkade/editor";
import { act, createElement, useRef, useState } from "react";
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
} from "../shell/unload-draft-persistence.ts";
import type { DocumentConflictState } from "./useDocumentSaveAndOutlineMutations.ts";
import { useDocumentEmergencyDraftLifecycle } from "./useDocumentEmergencyDraftLifecycle.ts";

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
});

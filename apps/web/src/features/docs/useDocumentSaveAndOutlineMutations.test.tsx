import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId } from "@inkade/core";
import { act, createElement, useRef, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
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
import { useDocumentSaveAndOutlineMutations } from "./useDocumentSaveAndOutlineMutations.ts";

const WORKSPACE_SCOPE = "http://localhost:3456";
const DOCUMENT_ID = asDocumentId("doc_saved_conflict");
const REMOTE_BODY = "# Saved\n\nremote";

describe("successful save clears conflicted emergency draft storage", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    clearStoredEmergencyArticleDraft(WORKSPACE_SCOPE, DOCUMENT_ID);
    window.localStorage.removeItem(`inkade:doc-emergency-conflict:v1:${WORKSPACE_SCOPE}:${DOCUMENT_ID}`);
    harness?.cleanup();
    harness = null;
  });

  it("clears the conflict marker together with the emergency draft", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_saved_conflict", locale: "en-US" });
    const savedDoc = makeTestDoc({
      id: DOCUMENT_ID,
      version: 2,
      contentMarkdown: REMOTE_BODY,
      contentText: REMOTE_BODY,
    });
    const client = createTestInkadeClient(() =>
      Promise.resolve(new Response(JSON.stringify({ document: savedDoc }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })),
    );
    const queryClient = createTestQueryClient();
    writeStoredEmergencyArticleDraft(WORKSPACE_SCOPE, {
      documentId: DOCUMENT_ID,
      baseVersion: 1,
      cleanMarkdown: "base",
      contentMarkdown: "local",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    writeConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, {
      documentId: DOCUMENT_ID,
      baseVersion: 1,
      serverDoc: savedDoc,
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    function Probe() {
      const latestDraftRef = useRef("local");
      const [, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setIsDirty] = useState(false);
      const [, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "unsaved">("idle");
      const { saveMutation } = useDocumentSaveAndOutlineMutations({
        t: ((key: string) => key) as never,
        documentId: DOCUMENT_ID,
        doc: savedDoc,
        splitDocId: null,
        latestDraftRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
      });
      return createElement(
        "button",
        {
          "data-testid": "save",
          onClick: () => saveMutation.mutate({
            targetDocId: DOCUMENT_ID,
            markdown: "local",
            expectedVersion: 1,
            silent: true,
          }),
        },
        "save",
      );
    }

    const handle = await renderWithApp(createElement(Probe), {
      client,
      container: harness.container,
      queryClient,
    });
    try {
      expect(readConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, DOCUMENT_ID)).not.toBeNull();
      await act(async () => {
        harness!.container.querySelector<HTMLButtonElement>('[data-testid="save"]')!.click();
        await Promise.resolve();
      });
      await waitForCondition(
        () =>
          readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, DOCUMENT_ID) === null &&
          readConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, DOCUMENT_ID) === null,
        { label: "successful save clears both persisted conflict halves" },
      );
    } finally {
      await handle.unmount();
    }
  });
});

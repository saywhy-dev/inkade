import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, type DocumentAutosaveStatus } from "@inkade/core";
import { act, useRef, useState } from "react";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import type { DocumentConflictState } from "./useDocumentSaveAndOutlineMutations.ts";
import { useDocumentSaveAndOutlineMutations } from "./useDocumentSaveAndOutlineMutations.ts";

const DOCUMENT_ID = asDocumentId("doc_p2_20_late_ack");

describe("P2-20 late successful save acknowledgement", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("keeps a conflict that appeared while the save was in flight and never flips back to saved", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_p2_20_late_ack", locale: "en-US" });
    const savedDoc = makeTestDoc({ id: DOCUMENT_ID, version: 2, contentMarkdown: "body" });
    const conflictDoc = makeTestDoc({ id: DOCUMENT_ID, version: 5, contentMarkdown: "server B" });
    let releaseSave!: () => void;
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    const client = createTestInkadeClient();
    client.documents.update = async () => {
      await saveGate;
      return savedDoc;
    };
    client.documents.get = () => Promise.resolve(conflictDoc);
    const queryClient = createTestQueryClient();

    const observed: { status: string; conflict: DocumentConflictState | null } = { status: "idle", conflict: null };
    let setConflictFromTest!: (next: DocumentConflictState | null) => void;
    const conflictRef: { current: DocumentConflictState | null } = { current: null };

    function Probe() {
      const [status, setStatus] = useState<DocumentAutosaveStatus>("idle");
      const [conflict, setConflictState] = useState<DocumentConflictState | null>(null);
      const latestDraftRef = useRef("body");
      setConflictFromTest = (next) => {
        conflictRef.current = next;
        setConflictState(next);
      };
      observed.status = status;
      observed.conflict = conflict;
      const { saveMutation } = useDocumentSaveAndOutlineMutations({
        t: ((key: string) => key) as never,
        documentId: DOCUMENT_ID,
        doc: savedDoc,
        splitDocId: null,
        conflictRef,
        latestDraftRef,
        setConflict: setConflictState,
        setIsDirty: () => {},
        setAutosaveStatus: setStatus,
      });
      return (
        <button
          data-testid="save"
          onClick={() =>
            saveMutation.mutate({
              targetDocId: DOCUMENT_ID,
              markdown: "body",
              expectedVersion: 1,
              silent: true,
            })
          }
          type="button"
        >
          save
        </button>
      );
    }

    const handle = await renderWithApp(<Probe />, {
      client,
      container: harness.container,
      queryClient,
    });
    try {
      await act(async () => {
        harness!.container.querySelector<HTMLButtonElement>('[data-testid="save"]')!.click();
        await Promise.resolve();
      });
      await act(async () => {
        setConflictFromTest({ serverDoc: conflictDoc });
        await Promise.resolve();
      });
      await act(async () => {
        releaseSave();
        await Promise.resolve();
      });
      await waitForCondition(() => observed.status !== "idle", {
        label: "save mutation settles",
      });

      expect(observed.status).not.toBe("saved");
      expect(observed.conflict).not.toBeNull();
      expect(observed.conflict?.serverDoc?.version).toBe(5);
    } finally {
      await handle.unmount();
    }
  });
});

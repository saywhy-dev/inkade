import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId, type DocumentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useState } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  useDocumentAnnotationUiState,
  type DocumentAnnotationUiState,
} from "../shared/document-annotation-ui-context.tsx";
import { useDocumentAnnotationProviderValue } from "./useDocumentAnnotationProviderValue.ts";

describe("useDocumentAnnotationProviderValue memo stability", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  test("preserves reference identity across body/version updates and unrelated state churn", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const client = createTestInkadeClient();
    const queryClient = createTestQueryClient();
    const docId = asDocumentId("doc_memo_1");
    const spaceId = asSpaceId("spc_memo_1");
    const initialDoc = makeTestDoc({
      id: docId,
      spaceId,
      title: "Stable Title",
      version: 1,
      contentMarkdown: "Initial body",
    });

    const observed: DocumentAnnotationUiState[] = [];
    const openDispatch = () => undefined;
    const setDeliveryReceipts = () => undefined;
    const setShowAgentDiff = () => undefined;
    const onBatchRevisionReady = () => undefined;

    function Probe({ doc, tick }: { readonly doc: DocumentRecord; readonly tick: number }) {
      const { t } = useInkadeTranslation();
      const [activeCommentId, setActiveCommentId] = useState<DocumentAnnotationUiState["activeCommentId"]>(null);
      const [statusFilter, setStatusFilter] = useState<DocumentAnnotationUiState["statusFilter"]>("all");
      const annotationUi = useDocumentAnnotationUiState({
        documentId: doc.id,
        activeCommentId,
        setActiveCommentId,
        statusFilter,
        setStatusFilter,
      });
      const value = useDocumentAnnotationProviderValue({
        annotationUi,
        doc,
        openDispatch,
        deliveryReceipts: annotationUi.deliveryReceipts,
        setDeliveryReceipts,
        setShowAgentDiff,
        onBatchRevisionReady,
        t,
      });
      observed.push(value);
      return <div data-tick={tick}>{doc.title}</div>;
    }

    const handle = await renderWithApp(<Probe doc={initialDoc} tick={0} />, {
      client,
      container: harness.container,
      queryClient,
    });
    const baseline = observed.at(-1);
    expect(baseline).toBeDefined();

    // Unrelated parent re-render
    await handle.rerender(<Probe doc={initialDoc} tick={1} />);
    expect(observed.at(-1)).toBe(baseline);

    // Body/version update with identical id, spaceId, and title
    const updatedBodyDoc = makeTestDoc({
      id: docId,
      spaceId,
      title: "Stable Title",
      version: 2,
      contentMarkdown: "Edited body content",
    });
    await handle.rerender(<Probe doc={updatedBodyDoc} tick={2} />);
    expect(observed.at(-1)).toBe(baseline);

    // Changing title updates onAskFromComment and returns a new provider reference
    const renamedDoc = makeTestDoc({
      id: docId,
      spaceId,
      title: "Renamed Title",
      version: 3,
      contentMarkdown: "Edited body content",
    });
    await handle.rerender(<Probe doc={renamedDoc} tick={3} />);
    expect(observed.at(-1)).not.toBe(baseline);

    await handle.unmount();
  });
});

import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asAttachmentId,
  asDocumentAssetId,
  asDocumentId,
  asWorkspaceId,
  type DocumentId,
  type UploadPdfWorkspaceResult,
} from "@inkade/core";
import { t } from "@inkade/i18n";
import { toastManager } from "@inkade/ui";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  WEB_TEST_ISO,
} from "../../../test-utils/factories.ts";
import {
  renderWithApp,
  type RenderedAppHandle,
} from "../../../test-utils/render-with-app.tsx";
import { useUploadLibraryPdfMutation } from "./useLibraryExtrasMutations.ts";

let harness: WebDomHarness | null = null;
let rendered: RenderedAppHandle | null = null;

afterEach(async () => {
  await rendered?.unmount();
  rendered = null;
  harness?.cleanup();
  harness = null;
});

function makeUploadResult(pageCount: number, docId: DocumentId): UploadPdfWorkspaceResult {
  const doc = makeTestDoc({ id: docId, title: `PDF ${pageCount}` });
  return {
    asset: {
      id: asDocumentAssetId(`ast_${docId}`),
      workspaceId: asWorkspaceId("ws_default"),
      attachmentId: asAttachmentId(`att_${docId}`),
      companionDocumentId: docId,
      assetKind: "pdf",
      pageCount,
      annotations: [],
      extractedPages: [],
      filename: `${docId}.pdf`,
      mimeType: "application/pdf",
      byteSize: 2048,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    },
    document: doc,
    nodes: [],
    downloadUrl: `/api/v1/pdf-assets/ast_${docId}/file`,
  };
}

describe("useUploadLibraryPdfMutation", () => {
  it("shows the background extraction toast for pageCount 0 and keeps the page-count toast for pageCount > 0", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const toastTitles: string[] = [];
    const originalAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((options: Parameters<typeof toastManager.add>[0]) => {
      if (typeof options.title === "string") toastTitles.push(options.title);
      return originalAdd(options);
    }) as typeof toastManager.add;

    let nextPageCount = 0;
    let nextDocId = asDocumentId("doc_pdf_lib_processing");
    const openedDocIds: DocumentId[] = [];
    const client = createTestInkadeClient();
    client.pdf.upload = () => Promise.resolve(makeUploadResult(nextPageCount, nextDocId));

    const mutationRef: {
      current: ReturnType<typeof useUploadLibraryPdfMutation> | null;
    } = { current: null };
    function Probe(): null {
      mutationRef.current = useUploadLibraryPdfMutation((docId) => openedDocIds.push(docId));
      return null;
    }

    try {
      rendered = await renderWithApp(<Probe />, { container: harness.container, client });
      await waitForCondition(() => mutationRef.current, { label: "upload mutation ready" });
      await act(async () => {
        await mutationRef.current!.mutateAsync({
          file: new File(["%PDF-1.4"], "processing.pdf", { type: "application/pdf" }),
        });
      });
      expect(toastTitles).toContain(t("pdfStudy.uploadPdfProcessingToast"));
      expect(openedDocIds).toEqual([nextDocId]);

      nextPageCount = 12;
      nextDocId = asDocumentId("doc_pdf_lib_ready");
      await act(async () => {
        await mutationRef.current!.mutateAsync({
          file: new File(["%PDF-1.4"], "ready.pdf", { type: "application/pdf" }),
        });
      });
      expect(toastTitles).toContain(t("pdfStudy.uploadPdfSuccessToast", { pages: 12 }));
      expect(toastTitles).not.toContain(t("pdfStudy.uploadPdfSuccessToast", { pages: 0 }));
      expect(openedDocIds).toEqual([
        asDocumentId("doc_pdf_lib_processing"),
        asDocumentId("doc_pdf_lib_ready"),
      ]);
    } finally {
      toastManager.add = originalAdd;
    }
  });
});

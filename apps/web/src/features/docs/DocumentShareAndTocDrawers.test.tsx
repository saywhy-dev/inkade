import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { asDocumentId, asShareLinkId, asSpaceId, asWorkspaceId, type ShareLink } from "@inkade/core";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { renderDetailDialogs } from "./document-detail-dialogs.tsx";
import { DocumentShareDialog } from "./DocumentShareAndTocDrawers.tsx";
import type { DocumentDetailState } from "./useDocumentDetailState.ts";

describe("DocumentShareDialog (W41)", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("renders all five clearly separated sharing & output sections and sorts active links first", async () => {
    harness = installWebDomHarness({ locale: "en-US", url: "https://inkade.example/docs/doc_1" });
    const expiredLink: ShareLink = {
      id: asShareLinkId("shr_exp"),
      workspaceId: asWorkspaceId("ws_default"),
      documentId: asDocumentId("doc_1"),
      token: "tok_expired_1",
      expiresAt: "2020-01-01T00:00:00.000Z",
      revokedAt: null,
      createdAt: "2019-12-01T00:00:00.000Z",
    };
    const activeLink: ShareLink = {
      id: asShareLinkId("shr_act"),
      workspaceId: asWorkspaceId("ws_default"),
      documentId: asDocumentId("doc_1"),
      token: "tok_active_1",
      expiresAt: null,
      revokedAt: null,
      createdAt: "2026-12-01T00:00:00.000Z",
    };

    const handle = await renderWithApp(
      <DocumentShareDialog
        activeShareLinks={[activeLink]}
        buildPublicShareUrl={(token) => `https://inkade.example/share/${token}`}
        creatingLink={false}
        docTitle="Architecture Brief"
        isPendingLinks={false}
        onCreateShareLink={() => {}}
        onExportDocx={() => {}}
        onExportHtml={() => {}}
        onExportMd={() => {}}
        onOpenChange={() => {}}
        onOpenDigitalGarden={() => {}}
        onOpenInspector={() => {}}
        onOpenPresentation={() => {}}
        onPrintPdf={() => {}}
        open
        shareLinks={[expiredLink, activeLink]}
      />,
      { container: harness.container },
    );

    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="document-share-dialog"]'),
        { label: "document share dialog rendered" },
      );
      expect(dialog.querySelector('[data-testid="share-section-private"]')).not.toBeNull();
      expect(dialog.querySelector('[data-testid="share-section-public"]')).not.toBeNull();
      expect(dialog.querySelector('[data-testid="share-section-garden"]')).not.toBeNull();
      expect(dialog.querySelector('[data-testid="share-section-export"]')).not.toBeNull();
      expect(dialog.querySelector('[data-testid="share-section-presentation"]')).not.toBeNull();

      const urls = [...dialog.querySelectorAll('[data-testid="share-link-url"]')].map(
        (el) => el.textContent,
      );
      expect(urls).toEqual([
        "https://inkade.example/share/tok_active_1",
        "https://inkade.example/share/tok_expired_1",
      ]);
      expect(dialog.textContent).toContain("Visible only to workspace members");
      expect(dialog.textContent).toContain("Start presentation");

      // Expired link hides copy & open actions while active link keeps them
      expect(dialog.querySelectorAll('a[target="_blank"]')).toHaveLength(1);
    } finally {
      await handle.unmount();
    }
  });

  it("renderDetailDialogs wires all 5 sharing & output sections with clickable actions and hides copy/open on revoked/expired rows", async () => {
    harness = installWebDomHarness({ locale: "en-US", url: "https://inkade.example/docs/doc_wired" });
    const called: string[] = [];
    const activeLink: ShareLink = {
      id: asShareLinkId("shr_w_act"),
      workspaceId: asWorkspaceId("ws_default"),
      documentId: asDocumentId("doc_wired"),
      token: "tok_w_active",
      expiresAt: null,
      revokedAt: null,
      createdAt: "2026-12-01T00:00:00.000Z",
    };
    const revokedLink: ShareLink = {
      id: asShareLinkId("shr_w_rev"),
      workspaceId: asWorkspaceId("ws_default"),
      documentId: asDocumentId("doc_wired"),
      token: "tok_w_revoked",
      expiresAt: null,
      revokedAt: "2026-12-02T00:00:00.000Z",
      createdAt: "2026-12-01T00:00:00.000Z",
    };

    const fakeState = {
      t: (key: string) => key,
      spaceName: "Research",
      spaces: [],
      workspaceDocs: [],
      navigation: { openDocument: () => {} },
      draft: { markdown: "" },
      stage: {
        toc: [],
        editing: false,
        effectiveTheme: "light",
        typographyPrefs: {},
        scrollToHeading: () => {},
        handleOpenWikilink: () => {},
      },
      review: {
        bindingsQuery: { data: [] },
        pendingDeleteCommentId: null,
        deletingComment: false,
        clearPendingDeleteComment: () => {},
        handleConfirmDeleteComment: () => Promise.resolve(),
        handleExportMd: () => { called.push("md"); },
        handleExportHtml: () => { called.push("html"); },
        handleExportDocx: () => { called.push("docx"); },
        handlePrintPdf: () => { called.push("pdf"); },
      },
      dialogs: {
        mobileTocOpen: false,
        setMobileTocOpen: () => {},
        shareOpen: true,
        setShareOpen: () => {},
        shareExpiry: "7d",
        setShareExpiry: () => {},
        presentationOpen: false,
        setPresentationOpen: (next: boolean) => { if (next) called.push("presentation"); },
        dispatchTarget: null,
        setDispatchTarget: () => {},
        activeShareLinks: [activeLink],
        shareLinks: [activeLink, revokedLink],
        shareLinksQuery: { isPending: false },
        buildPublicShareUrl: (token: string) => `https://inkade.example/share/${token}`,
        quickShareMutation: { isPending: false, mutate: () => { called.push("createShare"); } },
        revokeShareLinkMutation: { isPending: false, variables: null, mutateAsync: () => Promise.resolve() },
      },
      openInspectorTarget: () => {},
    } as unknown as DocumentDetailState;

    const fakeDoc = {
      id: asDocumentId("doc_wired"),
      spaceId: asSpaceId("spc_research"),
      title: "Wired Doc",
      contentMarkdown: "# Wired Doc",
    } as unknown as NonNullable<DocumentDetailState["doc"]>;

    const winWithBase = window as { __INKADE_BASE_PATH__?: string | undefined };
    const prevBasePath = winWithBase.__INKADE_BASE_PATH__;
    winWithBase.__INKADE_BASE_PATH__ = "/notes";
    const copiedTexts: string[] = [];
    const origClipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (text: string) => {
          copiedTexts.push(text);
          return Promise.resolve();
        },
      },
    });

    const handle = await renderWithApp(
      renderDetailDialogs({
        state: fakeState,
        doc: fakeDoc,
        supportsDirectMarkdown: true,
        onQueryInkadeView: () => Promise.reject(new Error("unused")),
        onIssueArtifactTicket: () => Promise.reject(new Error("unused")),
        onSubmitArtifactComment: () => Promise.reject(new Error("unused")),
        onOpenSecuritySettings: () => {},
      }),
      { container: harness.container },
    );

    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="document-share-dialog"]'),
        { label: "wired document share dialog" },
      );
      const privateCopyBtn = dialog.querySelector<HTMLButtonElement>('[data-testid="share-section-private"] button');
      expect(privateCopyBtn).not.toBeNull();
      expect(dialog.querySelector('[data-testid="share-section-garden"] button')).not.toBeNull();
      expect(dialog.querySelector('[data-testid="share-section-presentation"] button')).not.toBeNull();
      expect(dialog.querySelectorAll('a[target="_blank"]')).toHaveLength(1);
      expect(dialog.textContent).toContain("Revoked");

      await act(async () => {
        privateCopyBtn?.click();
        await Promise.resolve();
      });
      expect(copiedTexts.some((txt) => txt.endsWith("/notes/docs/doc_wired"))).toBe(true);

      const findButton = (label: string) =>
        [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
          (btn) => btn.textContent?.trim() === label,
        );
      act(() => {
        findButton("MD")?.click();
        findButton("HTML")?.click();
        findButton("DOCX")?.click();
        findButton("PDF")?.click();
        findButton("Start presentation")?.click();
      });
      expect(called).toEqual(["md", "html", "docx", "pdf", "presentation"]);
    } finally {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: origClipboard });
      winWithBase.__INKADE_BASE_PATH__ = prevBasePath;
      await handle.unmount();
    }
  });
});

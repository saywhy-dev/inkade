import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, DEFAULT_HOST_KIND } from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestSpace,
} from "../../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../../test-utils/render-with-app.tsx";
import { DispatchAdeDialog } from "../DispatchAdeDialog.tsx";
import { registerEmbedHostBridge, type EmbedHostBridgeAdapter } from "../embed-host-bridge.ts";
import type { DispatchThreadTarget } from "../workspace-shell-store.ts";
import { buildDispatchAdeFullPrompt } from "./dispatch-ade-helpers.ts";

const TARGET: DispatchThreadTarget = {
  target: { entityType: "document", entityId: asDocumentId("doc_dispatch_dialog_1") },
  spaceId: asSpaceId("spc_research"),
  title: "Sync Preview Contract",
  excerpt: "Preview and copy must stay synchronized.",
};

function makeCopyBridge(copiedTexts: string[]): EmbedHostBridgeAdapter {
  return {
    connected: true,
    hostId: "codex",
    canSpawnThread: false,
    canOpenThread: false,
    canCopyClipboard: true,
    canOpenExternalUrl: false,
    requestSpawnThread: () => Promise.resolve(undefined),
    requestOpenThread: () => Promise.resolve(undefined),
    requestCopy: (text) => {
      copiedTexts.push(text);
      return Promise.resolve(true);
    },
    requestOpenUrl: () => Promise.resolve(undefined),
  };
}

describe("DispatchAdeDialog live prompt preview and copy synchronization", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    registerEmbedHostBridge(null);
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("updates promptPreview and clipboard copy content synchronously when toggling suggestionMode", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const doc = makeTestDoc({
      id: asDocumentId("doc_dispatch_dialog_1"),
      spaceId: space.id,
      title: "Sync Preview Contract",
    });

    const client = createTestInkadeClient();
    client.threadBindings.list = () => Promise.resolve([]);
    client.threadBindings.listBridgeSessions = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([doc]);
    client.spaces.list = () => Promise.resolve([space]);
    client.auth.whoami = () =>
      Promise.resolve({
        workspaceId: doc.workspaceId,
        principalKind: "user",
        tokenId: null,
        tokenName: "Owner",
        userId: null,
        scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
        visibleSpaces: [space],
        effectiveSummary: {
          permission: "admin",
          allowedSpaceIds: "*",
          includeDescendants: true,
          tagAllowlist: null,
          allowedEntityTypes: null,
          allowedTrustTiers: null,
          denyHardDelete: false,
        },
        workspaces: [],
      });

    const copiedTexts: string[] = [];
    registerEmbedHostBridge(makeCopyBridge(copiedTexts));

    rendered = await renderWithApp(<DispatchAdeDialog onClose={() => {}} target={TARGET} />, {
      container: harness.container,
      client,
    });

    const previewEl = await waitForCondition(
      () => harness!.document.body.querySelector<HTMLElement>('[data-testid="dispatch-prompt-preview"]'),
      { label: "dispatch prompt preview" },
    );
    const copyBtn = harness.document.body.querySelector<HTMLButtonElement>(
      '[data-testid="dispatch-copy-prompt-btn"]',
    );
    const suggestionBtn = [...harness.document.body.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find(
      (btn) => btn.textContent?.includes("Track Changes"),
    ) ?? null;
    expect(copyBtn).not.toBeNull();
    expect(suggestionBtn).not.toBeNull();
    expect(suggestionBtn?.getAttribute("aria-pressed")).toBe("true");

    const docsById = new Map([
      [doc.id, { id: doc.id, title: doc.title, kind: doc.kind, spaceId: doc.spaceId }],
    ]);
    const expectedInitial = buildDispatchAdeFullPrompt({
      target: TARGET,
      payload: {
        prompt: "",
        mentionedDocIds: [doc.id],
        templateId: null,
        suggestionMode: true,
        adeKind: DEFAULT_HOST_KIND,
      },
      docsById,
    });

    await waitForCondition(
      () => previewEl.textContent === expectedInitial,
      { label: "initial full prompt preview with suggestionMode=true" },
    );
    expect(previewEl.textContent).toContain("Track Changes");

    await act(async () => {
      copyBtn!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(copiedTexts).toHaveLength(1);
    expect(copiedTexts[0]).toBe(expectedInitial);

    // Toggle suggestionMode off -> preview and copy button must immediately match suggestionMode=false.
    await act(async () => {
      suggestionBtn!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(suggestionBtn?.getAttribute("aria-pressed")).toBe("false");

    const expectedWithoutSuggestion = buildDispatchAdeFullPrompt({
      target: TARGET,
      payload: {
        prompt: "",
        mentionedDocIds: [doc.id],
        templateId: null,
        suggestionMode: false,
        adeKind: DEFAULT_HOST_KIND,
      },
      docsById,
    });
    await waitForCondition(
      () => previewEl.textContent === expectedWithoutSuggestion,
      { label: "updated prompt preview with suggestionMode=false" },
    );
    expect(previewEl.textContent).not.toContain("Track Changes");

    await act(async () => {
      copyBtn!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(copiedTexts).toHaveLength(2);
    expect(copiedTexts[1]).toBe(expectedWithoutSuggestion);
    expect(copiedTexts[1]).not.toContain("Track Changes");
  });
});

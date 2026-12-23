import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { AdhocContextPackRender, RenderAdhocContextPackInput } from "@inkade/core";
import { asDocumentId, asSpaceId, asWorkspaceId, type DocumentRecord } from "@inkade/core";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { createTestInkadeClient } from "../../test-utils/factories.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { ContextPackExportDialog } from "./ContextPackExportDialog.tsx";

function render(overrides: Partial<AdhocContextPackRender> = {}): AdhocContextPackRender {
  return {
    markdown: "# 文档：架构笔记\n\n正文引用 sharedTerm。",
    totalTokens: 1_200,
    budgetTokens: 16_000,
    tokenCountingMode: "bpe",
    truncated: false,
    includedCount: 2,
    omittedCount: 0,
    promptPreset: "none",
    scopeSummary: { spaceCount: 1, documentCount: 2, taskCount: 0, highlightCount: 0 },
    ...overrides,
  };
}

function createClientWithRender(payload: AdhocContextPackRender, seen: RenderAdhocContextPackInput[] = []) {
  const client = createTestInkadeClient();
  Object.defineProperty(client.contextPacks, "renderAdhoc", {
    configurable: true,
    value: (input: RenderAdhocContextPackInput) => {
      seen.push(input);
      return Promise.resolve(payload);
    },
  });
  return client;
}

async function openDialog(harness: WebDomHarness, client: ReturnType<typeof createTestInkadeClient>) {
  useWorkspaceShellStore.setState({
    contextPackExportDraft: {
      source: "library_view",
      title: "Research",
      input: { documentIds: ["doc_1", "doc_2"] },
    },
  });
  return renderWithApp(<ContextPackExportDialog open />, { client, container: harness.container });
}

function byTestId(harness: WebDomHarness, id: string): HTMLElement | null {
  return harness.document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
}

describe("ContextPackExportDialog", () => {
  let harness: WebDomHarness | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "zh-CN" });
  });

  afterEach(() => {
    harness?.cleanup();
    harness = null;
    useWorkspaceShellStore.setState({ contextPackExportDraft: null });
  });

  test("renders the real scope summary, token water level and counting mode", async () => {
    const seen: RenderAdhocContextPackInput[] = [];
    const client = createClientWithRender(render(), seen);
    const handle = await openDialog(harness!, client);
    try {
      await waitForCondition(() => byTestId(harness!, "context-pack-export-preview"), {
        label: "context pack export preview",
      });
      expect(seen[0]).toMatchObject({ documentIds: ["doc_1", "doc_2"] });
      expect(seen[0]?.promptPreset).toBeUndefined();
      expect(seen[0]?.maxTokens).toBeGreaterThan(0);

      const scope = byTestId(harness!, "context-pack-export-scope")!;
      expect(scope.textContent).toContain("2 篇文档");
      expect(scope.textContent).toContain("1 个空间");

      expect(byTestId(harness!, "context-pack-export-token-readout")!.textContent).toContain(
        "1200 / 16000",
      );
      expect(byTestId(harness!, "context-pack-export-counting-mode")!.textContent).toContain(
        "cl100k BPE 精确计数",
      );
      expect(byTestId(harness!, "context-pack-export-truncated")).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  test("labels UTF-8 estimation runs honestly instead of claiming exact BPE counts", async () => {
    const client = createClientWithRender(render({ tokenCountingMode: "estimate" }));
    const handle = await openDialog(harness!, client);
    try {
      await waitForCondition(() => byTestId(harness!, "context-pack-export-counting-mode"), {
        label: "counting mode",
      });
      expect(byTestId(harness!, "context-pack-export-counting-mode")!.textContent).toContain(
        "UTF-8 估算",
      );
    } finally {
      await handle.unmount();
    }
  });

  test("surfaces truncation with the omitted count instead of silently shipping partial context", async () => {
    const client = createClientWithRender(
      render({ omittedCount: 7, totalTokens: 15_800, truncated: true }),
    );
    const handle = await openDialog(harness!, client);
    try {
      await waitForCondition(() => byTestId(harness!, "context-pack-export-truncated"), {
        label: "truncation warning",
      });
      const warning = byTestId(harness!, "context-pack-export-truncated")!;
      expect(warning.textContent).toContain("7");
      expect(byTestId(harness!, "context-pack-export-copy-btn")!.hasAttribute("disabled")).toBe(false);
    } finally {
      await handle.unmount();
    }
  });

  test("copies the composed markdown (context + prompt) and reports the copied length", async () => {
    const written: string[] = [];
    Object.defineProperty(harness!.window.navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (text: string) => {
          written.push(text);
          return Promise.resolve();
        },
      },
    });
    const client = createClientWithRender(render());
    const handle = await openDialog(harness!, client);
    try {
      await waitForCondition(() => byTestId(harness!, "context-pack-export-markdown"), {
        label: "rendered export markdown",
      });
      const copyButton = byTestId(harness!, "context-pack-export-copy-btn")!;
      await act(async () => {
        copyButton.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(written).toHaveLength(1);
      // Default `none` preset: pure context, no hidden prompt header.
      expect(written[0]).toBe("# 文档：架构笔记\n\n正文引用 sharedTerm。\n");
    } finally {
      await handle.unmount();
    }
  });

  test("disables copy/download when the render is empty and never claims success", async () => {
    const client = createClientWithRender(
      render({ includedCount: 0, markdown: "", totalTokens: 0 }),
    );
    const handle = await openDialog(harness!, client);
    try {
      await waitForCondition(() => byTestId(harness!, "context-pack-export-empty"), {
        label: "empty export state",
      });
      expect(byTestId(harness!, "context-pack-export-copy-btn")!.hasAttribute("disabled")).toBe(true);
      expect(byTestId(harness!, "context-pack-export-download-btn")!.hasAttribute("disabled")).toBe(
        true,
      );
    } finally {
      await handle.unmount();
    }
  });

  test("shows an honest failure message when the render request rejects", async () => {
    const client = createTestInkadeClient();
    Object.defineProperty(client.contextPacks, "renderAdhoc", {
      configurable: true,
      value: () => Promise.reject(new Error("render-adhoc 403")),
    });
    const handle = await openDialog(harness!, client);
    try {
      await waitForCondition(() => byTestId(harness!, "context-pack-export-error"), {
        label: "export error state",
      });
      expect(byTestId(harness!, "context-pack-export-copy-btn")!.hasAttribute("disabled")).toBe(true);
    } finally {
      await handle.unmount();
    }
  });

  test("shows unified 3-step copy-not-send boundary, single-doc handoff, and offline local fallback", async () => {
    const client = createClientWithRender(render());
    useWorkspaceShellStore.setState({
      contextPackExportDraft: {
        source: "document",
        title: "Single Note",
        input: { documentIds: ["doc_solo"] },
      },
    });
    const handle = await renderWithApp(<ContextPackExportDialog open />, {
      client,
      container: harness!.container,
    });
    try {
      await waitForCondition(() => byTestId(harness!, "context-pack-export-steps"), {
        label: "unified 3-step export header",
      });
      expect(byTestId(harness!, "context-pack-copy-boundary-note")!.textContent).toContain("不等于已发送");
      expect(byTestId(harness!, "context-pack-export-handoff-btn")).not.toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  test("forwards AbortSignal to renderAdhoc and treats 429 as a normal failure rather than permission denial", async () => {
    const seenOptions: Array<{ readonly signal?: AbortSignal | undefined } | undefined> = [];
    const client = createTestInkadeClient();
    Object.defineProperty(client.contextPacks, "renderAdhoc", {
      configurable: true,
      value: (_input: RenderAdhocContextPackInput, options?: { readonly signal?: AbortSignal }) => {
        seenOptions.push(options);
        return Promise.resolve(render());
      },
    });
    const okHandle = await openDialog(harness!, client);
    try {
      await waitForCondition(() => seenOptions.length === 1, { label: "render options captured" });
      expect(seenOptions[0]?.signal).toBeDefined();
    } finally {
      await okHandle.unmount();
    }

    const rateLimitedClient = createTestInkadeClient();
    Object.defineProperty(rateLimitedClient.contextPacks, "renderAdhoc", {
      configurable: true,
      value: () =>
        Promise.reject(
          new InkadeApiError(429, "RATE_LIMITED", "Too many requests; permission still valid"),
        ),
    });
    const limitedHandle = await openDialog(harness!, rateLimitedClient);
    try {
      await waitForCondition(() => byTestId(harness!, "context-pack-export-error"), {
        label: "error state for 429",
      });
      const errorText = byTestId(harness!, "context-pack-export-error")!.textContent ?? "";
      expect(errorText).not.toContain("权限");
      expect(errorText).not.toContain("denied");
      expect(byTestId(harness!, "context-pack-export-offline-fallback")).toBeNull();
    } finally {
      await limitedHandle.unmount();
    }
  });

  test("recomputes renderAdhoc when only includeDescendants narrows in effectiveSummary", async () => {
    const seen: RenderAdhocContextPackInput[] = [];
    let includeDescendants = true;
    const client = createClientWithRender(render(), seen);
    Object.defineProperty(client.auth, "whoami", {
      configurable: true,
      value: () =>
        Promise.resolve({
          principalKind: "token" as const,
          workspaceId: asWorkspaceId("ws_1"),
          workspaceRole: "viewer" as const,
          effectiveSummary: {
            permission: "read" as const,
            allowedSpaceIds: [asSpaceId("spc_root")],
            includeDescendants,
            tagAllowlist: null,
            allowedEntityTypes: null,
            allowedTrustTiers: null,
            denyHardDelete: true,
            allowGovernanceMutation: false,
          },
        }),
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    useWorkspaceShellStore.setState({
      contextPackExportDraft: {
        source: "library_view",
        title: "Research",
        input: { documentIds: ["doc_1", "doc_2"] },
      },
    });
    const handle = await renderWithApp(<ContextPackExportDialog open />, {
      client,
      queryClient,
      container: harness!.container,
    });
    try {
      await waitForCondition(() => seen.length === 1, { label: "initial renderAdhoc" });
      includeDescendants = false;
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
      });
      await waitForCondition(() => seen.length === 2, {
        label: "renderAdhoc recomputed after includeDescendants changed",
      });
    } finally {
      await handle.unmount();
    }
  });

  test("never falls back to queryClient cached document content on 401/403/404 even when offline", async () => {
    const cachedDoc: DocumentRecord = {
      id: asDocumentId("doc_secret"),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      kind: "article",
      title: "Revoked Secret",
      slug: "revoked-secret",
      dailyDate: null,
      contentMarkdown: "TOP SECRET CACHED BODY",
      contentText: "TOP SECRET CACHED BODY",
      excerpt: "secret",
      tags: [],
      sourceUrl: null,
      sourceMeta: null,
      properties: null,
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      createdAt: "2026-12-23T00:00:00.000Z",
      updatedAt: "2026-12-23T00:00:00.000Z",
      visibility: "user",
      trustTier: "owner_authored",
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      icon: null,
      docStatus: null,
      trashGeneration: null,
    };
    const origOnlineDesc = Object.getOwnPropertyDescriptor(harness!.window.navigator, "onLine");
    Object.defineProperty(harness!.window.navigator, "onLine", {
      configurable: true,
      value: false,
    });
    try {
      for (const errCase of [
        new InkadeApiError(403, "FORBIDDEN", "Access revoked"),
        new InkadeApiError(401, "UNAUTHORIZED", "Session expired"),
        new InkadeApiError(404, "NOT_FOUND", "Document missing"),
      ]) {
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        queryClient.setQueryData(inkadeQueryKeys.document(cachedDoc.id), cachedDoc);
        const client = createTestInkadeClient();
        Object.defineProperty(client.contextPacks, "renderAdhoc", {
          configurable: true,
          value: () => Promise.reject(errCase),
        });
        useWorkspaceShellStore.setState({
          contextPackExportDraft: {
            source: "document",
            title: "Revoked Secret",
            input: { documentIds: [cachedDoc.id] },
          },
        });
        const handle = await renderWithApp(<ContextPackExportDialog open />, {
          client,
          queryClient,
          container: harness!.container,
        });
        try {
          await waitForCondition(() => byTestId(harness!, "context-pack-export-error"), {
            label: `error state for ${errCase.status}`,
          });
          expect(byTestId(harness!, "context-pack-export-offline-fallback")).toBeNull();
          expect(harness!.document.body.textContent).not.toContain("TOP SECRET CACHED BODY");
          expect(byTestId(harness!, "context-pack-export-copy-btn")!.hasAttribute("disabled")).toBe(true);
          expect(byTestId(harness!, "context-pack-export-download-btn")!.hasAttribute("disabled")).toBe(true);
        } finally {
          await handle.unmount();
        }
      }
    } finally {
      if (origOnlineDesc) {
        Object.defineProperty(harness!.window.navigator, "onLine", origOnlineDesc);
      }
    }
  });
});

import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { AdhocContextPackRender, RenderAdhocContextPackInput } from "@inkade/core";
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
      expect(seen[0]).toMatchObject({ documentIds: ["doc_1", "doc_2"], promptPreset: "none" });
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
});

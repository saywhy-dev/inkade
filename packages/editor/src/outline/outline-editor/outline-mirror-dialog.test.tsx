import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { asDocumentId, asOutlineNodeId, type OutlineNode } from "@inkade/core";
import { enUS, InkadeI18nProvider } from "@inkade/i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  flushEditorTasks,
  installEditorDomEnv,
  waitForCondition,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";
import { OutlineMirrorDialog } from "./OutlineMirrorDialog.tsx";
import type { ProseMirrorWorkspaceDocSummary, WorkspaceOutlineSearchMatch } from "./types.ts";

function setNativeInputValue(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function makeOutlineNode(id: string, text: string): OutlineNode {
  return {
    id: asOutlineNodeId(id),
    documentId: asDocumentId("doc_src"),
    parentNodeId: null,
    orderKey: "a0",
    collapsed: false,
    checked: null,
    contentMarkdown: text,
    contentText: text,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    mirrorOfNodeId: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    deletedAt: null,
    noteMarkdown: "",
    noteText: "",
    mirrorCount: null,
  };
}

const WORKSPACE_DOCS: readonly ProseMirrorWorkspaceDocSummary[] = [
  { id: asDocumentId("doc_src"), title: "Current Outline", slug: "current", kind: "outline", excerpt: "", updatedAt: "2026-01-01T00:00:00Z" },
  { id: asDocumentId("doc_target_1"), title: "Project Atlas", slug: "project-atlas", kind: "outline", excerpt: "", updatedAt: "2026-01-01T00:00:00Z" },
  { id: asDocumentId("doc_target_2"), title: "Sprint Board", slug: "sprint-board", kind: "outline", excerpt: "", updatedAt: "2026-01-01T00:00:00Z" },
  { id: asDocumentId("doc_article"), title: "Article Doc", slug: "article-doc", kind: "article", excerpt: "", updatedAt: "2026-01-01T00:00:00Z" },
];

describe("OutlineMirrorDialog", () => {
  let domEnv: EditorDomEnv | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
  });

  afterEach(async () => {
    if (root) {
      const current = root;
      root = null;
      await act(async () => {
        current.unmount();
        await Promise.resolve();
      });
    }
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  it("renders push mirror targets, filters by query, supports keyboard navigation and confirmation", async () => {
    const mountRoot = createRoot(domEnv!.container);
    root = mountRoot;
    const pushed: Array<{ nodeId: string; targetDocId: string }> = [];
    let closed = 0;
    const sourceNode = makeOutlineNode("nd_src_1", "Key decision milestone");

    await act(async () => {
      mountRoot.render(
        <InkadeI18nProvider locale="en-US">
          <OutlineMirrorDialog
            currentDocumentId={asDocumentId("doc_src")}
            localNodes={[sourceNode]}
            onClose={() => {
              closed += 1;
            }}
            onConfirmPullMirror={() => Promise.resolve()}
            onConfirmPushMirror={(node, targetId) => {
              pushed.push({ nodeId: node.id, targetDocId: targetId });
              return Promise.resolve();
            }}
            state={null}
            workspaceDocs={WORKSPACE_DOCS}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });
    expect(domEnv!.document.body.textContent).not.toContain(enUS.mirrorNode.mirrorPickerTitle);

    await act(async () => {
      mountRoot.render(
        <InkadeI18nProvider locale="en-US">
          <OutlineMirrorDialog
            currentDocumentId={asDocumentId("doc_src")}
            localNodes={[sourceNode]}
            onClose={() => {
              closed += 1;
            }}
            onConfirmPullMirror={() => Promise.resolve()}
            onConfirmPushMirror={(node, targetId) => {
              pushed.push({ nodeId: node.id, targetDocId: targetId });
              return Promise.resolve();
            }}
            state={{ mode: "push", sourceNode }}
            workspaceDocs={WORKSPACE_DOCS}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    expect(domEnv!.document.body.textContent).toContain("Key decision milestone");
    expect(domEnv!.document.body.textContent).toContain("Project Atlas");
    expect(domEnv!.document.body.textContent).not.toContain("Article Doc");

    const searchInput = domEnv!.document.body.querySelector<HTMLInputElement>(
      `input[placeholder="${enUS.mirrorNode.mirrorPickerSearchPlaceholder}"]`,
    );
    expect(searchInput).not.toBeNull();

    // Navigate with ArrowDown / ArrowUp / Enter
    await act(async () => {
      searchInput!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      searchInput!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
      searchInput!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
    });

    await waitForCondition(() => pushed.length === 1 && closed === 1);
    expect(pushed[0]).toEqual({ nodeId: "nd_src_1", targetDocId: "doc_target_1" });

    // Filter to empty state & test Escape close
    await act(async () => {
      setNativeInputValue(searchInput!, "nonexistent-match");
      await Promise.resolve();
    });
    expect(domEnv!.document.body.textContent).toContain(enUS.mirrorNode.mirrorPickerEmpty);

    await act(async () => {
      searchInput!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await Promise.resolve();
    });
    expect(closed).toBeGreaterThanOrEqual(2);
  });

  it("handles pull mirror local nodes, async workspace search success, and async search failure", async () => {
    const mountRoot = createRoot(domEnv!.container);
    root = mountRoot;
    const pulled: string[] = [];
    const localNode = makeOutlineNode("nd_local_1", "Local outline bullet");

    // 1. Local pull mode (no onSearchWorkspaceNodes)
    await act(async () => {
      mountRoot.render(
        <InkadeI18nProvider locale="en-US">
          <OutlineMirrorDialog
            currentDocumentId={asDocumentId("doc_src")}
            localNodes={[localNode]}
            onClose={() => {}}
            onConfirmPullMirror={(match) => {
              pulled.push(match.node.id);
              return Promise.resolve();
            }}
            onConfirmPushMirror={() => Promise.resolve()}
            state={{ mode: "pull" }}
            workspaceDocs={WORKSPACE_DOCS}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const localBtn = [...domEnv!.document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Local outline bullet"),
    );
    expect(localBtn).toBeDefined();
    await act(async () => {
      localBtn!.click();
      await Promise.resolve();
    });
    await waitForCondition(() => pulled.length === 1);
    expect(pulled).toEqual(["nd_local_1"]);

    // 2. Async search mode
    const remoteMatch: WorkspaceOutlineSearchMatch = {
      node: makeOutlineNode("nd_remote_1", "Remote architecture node"),
      documentId: asDocumentId("doc_target_1"),
      documentTitle: "Project Atlas",
    };

    await act(async () => {
      mountRoot.render(
        <InkadeI18nProvider locale="en-US">
          <OutlineMirrorDialog
            currentDocumentId={asDocumentId("doc_src")}
            localNodes={[]}
            onClose={() => {}}
            onConfirmPullMirror={(match) => {
              pulled.push(match.node.id);
              return Promise.resolve();
            }}
            onConfirmPushMirror={() => Promise.resolve()}
            onSearchWorkspaceNodes={() => Promise.resolve([remoteMatch])}
            state={{ mode: "pull", insertAfterNodeId: asOutlineNodeId("nd_after") }}
            workspaceDocs={WORKSPACE_DOCS}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    await waitForCondition(
      () => domEnv!.document.body.textContent?.includes("Remote architecture node") ?? false,
      { timeoutMs: 3000 },
    );

    const remoteBtn = [...domEnv!.document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Remote architecture node"),
    );
    await act(async () => {
      remoteBtn?.click();
      await Promise.resolve();
    });
    await waitForCondition(() => pulled.includes("nd_remote_1"));

    // 3. Async search failure branch
    await act(async () => {
      mountRoot.render(
        <InkadeI18nProvider locale="en-US">
          <OutlineMirrorDialog
            currentDocumentId={asDocumentId("doc_src")}
            localNodes={[]}
            onClose={() => {}}
            onConfirmPullMirror={() => Promise.resolve()}
            onConfirmPushMirror={() => Promise.resolve()}
            onSearchWorkspaceNodes={() => Promise.reject(new Error("Search unavailable"))}
            state={{ mode: "pull" }}
            workspaceDocs={WORKSPACE_DOCS}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });
    await waitForCondition(
      () => domEnv!.document.body.textContent?.includes(enUS.common.pleaseRetry) ?? false,
      { timeoutMs: 3000 },
    );
    expect(domEnv!.document.body.textContent).not.toContain("Remote architecture node");
  });

  it("keeps the dialog open and shows an alert when mirror creation rejects", async () => {
    const mountRoot = createRoot(domEnv!.container);
    root = mountRoot;
    let closed = 0;
    const sourceNode = makeOutlineNode("nd_src_err", "Failing mirror node");
    await act(async () => {
      mountRoot.render(
        <InkadeI18nProvider locale="en-US">
          <OutlineMirrorDialog
            currentDocumentId={asDocumentId("doc_src")}
            localNodes={[sourceNode]}
            onClose={() => {
              closed += 1;
            }}
            onConfirmPullMirror={() => Promise.resolve()}
            onConfirmPushMirror={() => Promise.reject(new Error("Mirror write failed"))}
            state={{ mode: "push", sourceNode }}
            workspaceDocs={WORKSPACE_DOCS}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });
    const listbox = domEnv!.document.body.querySelector('[role="listbox"]');
    expect(listbox?.getAttribute("aria-label")).toBe(enUS.mirrorNode.mirrorPickerTitle);
    const targetBtn = [...domEnv!.document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')][0];
    expect(targetBtn).toBeDefined();
    await act(async () => {
      targetBtn!.click();
      await Promise.resolve();
    });
    const errAlert = await waitForCondition(
      () => domEnv!.document.body.querySelector('[data-testid="mirror-dialog-error"]'),
      { timeoutMs: 2000 },
    );
    expect(errAlert.getAttribute("role")).toBe("alert");
    expect(closed).toBe(0);
  });
});

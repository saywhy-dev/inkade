import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asThreadBindingId,
  type AdeThreadBinding,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import { initInkadeI18n, InkadeI18nProvider } from "@inkade/i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushEditorTasks, installEditorDomEnv, type EditorDomEnv } from "../../test-utils/dom-env.ts";
import { OutlineMetaPortals } from "./OutlineMetaPortals.tsx";
import { resolveOutlineNodeMetaViewModel } from "./outline-meta-view-model.ts";

let domEnv: EditorDomEnv | null = null;
let root: Root | null = null;

beforeAll(() => {
  initInkadeI18n("en-US");
});

beforeEach(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

afterEach(async () => {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  await flushEditorTasks();
  domEnv?.cleanup();
  domEnv = null;
});

function makeNode(
  id: string,
  overrides: Partial<OutlineNode> = {},
): OutlineNode {
  return {
    id: asOutlineNodeId(id),
    documentId: asDocumentId("doc_outline_agent"),
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: `Item ${id}`,
    contentText: `Item ${id}`,
    checked: null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    mirrorOfNodeId: null,
    rolledOverToDocId: null,
    deletedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    noteMarkdown: "",
    noteText: "",
    mirrorCount: null,
    embeddedEntity: null,
    ...overrides,
  };
}

describe("Outline agent badge inheritance noise reduction", () => {
  it("shows Agent badge on root or human->agent boundary nodes and suppresses repetitive child badges when parent is already agent", () => {
    const rootAgent = makeNode("nod_root_agent", { authorType: "agent", parentNodeId: null });
    const childAgent = makeNode("nod_child_agent", {
      authorType: "agent",
      parentNodeId: rootAgent.id,
    });
    const grandchildAgent = makeNode("nod_grand_agent", {
      authorType: "agent",
      parentNodeId: childAgent.id,
    });

    const rootHuman = makeNode("nod_root_human", { authorType: "human", parentNodeId: null });
    const boundaryAgent = makeNode("nod_boundary_agent", {
      authorType: "agent",
      parentNodeId: rootHuman.id,
    });
    const childAfterHumanBoundary = makeNode("nod_after_boundary", {
      authorType: "agent",
      parentNodeId: boundaryAgent.id,
    });

    const activeById = new Map<OutlineNodeId, OutlineNode>(
      [
        rootAgent,
        childAgent,
        grandchildAgent,
        rootHuman,
        boundaryAgent,
        childAfterHumanBoundary,
      ].map((node) => [node.id, node]),
    );
    const emptyBindings = new Map<OutlineNodeId, readonly AdeThreadBinding[]>();

    const toAttrs = (node: OutlineNode) => ({
      nodeId: node.id,
      authorType: node.authorType === "agent" ? ("agent" as const) : ("human" as const),
      sourceBindingId: node.sourceBindingId ?? null,
      mirrorOfNodeId: node.mirrorOfNodeId ?? null,
      rolledOverToDocId: node.rolledOverToDocId ?? null,
    });

    const vmRoot = resolveOutlineNodeMetaViewModel(toAttrs(rootAgent), activeById, emptyBindings);
    expect(vmRoot.authorType).toBe("agent");
    expect(vmRoot.inheritedAgentProvenance).toBe(false);
    expect(vmRoot.showAgentBadge).toBe(true);
    expect(vmRoot.needsSlot).toBe(true);

    const vmChild = resolveOutlineNodeMetaViewModel(toAttrs(childAgent), activeById, emptyBindings);
    expect(vmChild.authorType).toBe("agent");
    expect(vmChild.inheritedAgentProvenance).toBe(true);
    expect(vmChild.showAgentBadge).toBe(false);
    expect(vmChild.needsSlot).toBe(false);

    const vmGrandchild = resolveOutlineNodeMetaViewModel(
      toAttrs(grandchildAgent),
      activeById,
      emptyBindings,
    );
    expect(vmGrandchild.authorType).toBe("agent");
    expect(vmGrandchild.inheritedAgentProvenance).toBe(true);
    expect(vmGrandchild.showAgentBadge).toBe(false);
    expect(vmGrandchild.needsSlot).toBe(false);

    const vmBoundary = resolveOutlineNodeMetaViewModel(
      toAttrs(boundaryAgent),
      activeById,
      emptyBindings,
    );
    expect(vmBoundary.inheritedAgentProvenance).toBe(false);
    expect(vmBoundary.showAgentBadge).toBe(true);
    expect(vmBoundary.needsSlot).toBe(true);

    const vmChildAfterBoundary = resolveOutlineNodeMetaViewModel(
      toAttrs(childAfterHumanBoundary),
      activeById,
      emptyBindings,
    );
    expect(vmChildAfterBoundary.inheritedAgentProvenance).toBe(true);
    expect(vmChildAfterBoundary.showAgentBadge).toBe(false);
    expect(vmChildAfterBoundary.needsSlot).toBe(false);

    // If an inherited agent child still has mirror/binding metadata, needsSlot remains true for those badges
    const vmChildWithMirror = resolveOutlineNodeMetaViewModel(
      { ...toAttrs(childAgent), mirrorOfNodeId: rootHuman.id },
      activeById,
      new Map([[childAgent.id, [{ id: asThreadBindingId("bnd_x") } as AdeThreadBinding]]]),
    );
    expect(vmChildWithMirror.showAgentBadge).toBe(false);
    expect(vmChildWithMirror.needsSlot).toBe(true);
  });

  it("renders Agent badge pill inside OutlineMetaPortals only for boundary/root agent nodes", async () => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
    const container = domEnv.container;
    root = createRoot(container);

    const rootAgent = makeNode("nod_p_root", { authorType: "agent", parentNodeId: null });
    const childAgent = makeNode("nod_p_child", {
      authorType: "agent",
      parentNodeId: rootAgent.id,
    });
    const activeById = new Map<OutlineNodeId, OutlineNode>([
      [rootAgent.id, rootAgent],
      [childAgent.id, childAgent],
    ]);

    const elRoot = domEnv.document.createElement("div");
    const elChild = domEnv.document.createElement("div");
    container.append(elRoot, elChild);

    await act(async () => {
      root!.render(
        <InkadeI18nProvider locale="en-US">
          <OutlineMetaPortals
            activeById={activeById}
            bindingsByNode={new Map()}
            metaSlotEntries={[
              { nodeId: rootAgent.id, el: elRoot },
              { nodeId: childAgent.id, el: elChild },
            ]}
            onFocusNode={() => undefined}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    expect(elRoot.querySelector('[data-testid="outline-agent-badge"]')?.textContent).toContain("Agent");
    expect(elChild.querySelector('[data-testid="outline-agent-badge"]')).toBeNull();
  });
});

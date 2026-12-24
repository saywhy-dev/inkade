import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { asDocumentId, asOutlineNodeId } from "@inkade/core";
import { enUS, InkadeI18nProvider } from "@inkade/i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  flushEditorTasks,
  installEditorDomEnv,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";
import { OutlineTriggerPopover } from "./OutlineTriggerPopover.tsx";
import type {
  ActiveTrigger,
  OutlineKindLabels,
  OutlineTriggerItem,
  ProseMirrorWorkspaceDocSummary,
} from "./types.ts";

const KIND_LABELS: OutlineKindLabels = {
  article: "Article",
  outline: "Outline",
  clip: "Clip",
};

const DOC_1: ProseMirrorWorkspaceDocSummary = {
  id: asDocumentId("doc_trigger_1"),
  title: "Kernel Architecture",
  slug: "kernel-architecture",
  kind: "article",
  excerpt: "Layered core design",
  updatedAt: "2026-06-01T10:00:00.000Z",
};

const BASE_TRIGGER: ActiveTrigger = {
  kind: "at",
  itemPos: 0,
  paraStart: 1,
  startOffset: 0,
  endOffset: 3,
  query: "ker",
  coords: { top: 40, left: 60, bottom: 58 },
};

describe("OutlineTriggerPopover", () => {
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

  it("renders all OutlineTriggerItem variants, hover preview, and selection callbacks", async () => {
    const mountRoot = createRoot(domEnv!.container);
    root = mountRoot;
    const hovered: number[] = [];
    const selected: number[] = [];

    const items: readonly OutlineTriggerItem[] = [
      { type: "at-doc", doc: DOC_1 },
      { type: "at-date", id: "today", isoDate: "2026-06-01", label: "Today" },
      { type: "at-ade" },
      {
        type: "slash",
        cmd: {
          id: "todo",
          label: "Toggle Todo",
          description: "Convert node to task",
          icon: null,
        },
      },
      {
        type: "blockref",
        node: {
          id: asOutlineNodeId("nd_ref_1234567890"),
          documentId: asDocumentId("doc_trigger_1"),
          parentNodeId: null,
          orderKey: "a0",
          collapsed: false,
          checked: null,
          contentMarkdown: "Referenced block line",
          contentText: "Referenced block line",
          noteMarkdown: "",
          noteText: "",
          authorType: "human",
          authorId: null,
          sourceBindingId: null,
          mirrorOfNodeId: null,
          mirrorCount: null,
          rolledOverToDocId: null,
          embeddedEntity: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          deletedAt: null,
        },
      },
      { type: "tag", tag: "architecture" },
    ];

    const docsByKey = new Map<string, ProseMirrorWorkspaceDocSummary>([[DOC_1.id, DOC_1]]);

    await act(async () => {
      mountRoot.render(
        <InkadeI18nProvider locale="en-US">
          <OutlineTriggerPopover
            activeTrigger={BASE_TRIGGER}
            docsByKey={docsByKey}
            filteredTriggerItems={items}
            kindLabels={KIND_LABELS}
            onHoverIndex={(idx) => hovered.push(idx)}
            onSelectIndex={(idx) => selected.push(idx)}
            triggerIndex={0}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const menu = domEnv!.document.body.querySelector("[data-slot='outline-trigger-menu']");
    expect(menu).not.toBeNull();
    expect(domEnv!.document.body.textContent).toContain("Kernel Architecture");
    expect(domEnv!.document.body.textContent).toContain("Today");
    expect(domEnv!.document.body.textContent).toContain("2026-06-01");
    expect(domEnv!.document.body.textContent).toContain(enUS.editor.atBindAdeLabel);
    expect(domEnv!.document.body.textContent).toContain("Toggle Todo");
    expect(domEnv!.document.body.textContent).toContain("Referenced block line");
    expect(domEnv!.document.body.textContent).toContain("architecture");

    const buttons = [...menu!.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons.length).toBe(6);
    expect(buttons.every((btn) => btn.getAttribute("role") === "option")).toBe(true);
    expect(buttons[0]?.getAttribute("aria-selected")).toBe("true");
    expect(buttons[1]?.getAttribute("aria-selected")).toBe("false");

    await act(async () => {
      for (const btn of buttons) {
        btn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      }
      buttons[0]?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      buttons[2]?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      await Promise.resolve();
    });

    expect(hovered).toEqual([0, 1, 2, 3, 4, 5]);
    expect(selected).toEqual([0, 2]);
  });

  it("renders empty states for tag and non-tag triggers", async () => {
    const mountRoot = createRoot(domEnv!.container);
    root = mountRoot;

    await act(async () => {
      mountRoot.render(
        <InkadeI18nProvider locale="en-US">
          <div>
            <OutlineTriggerPopover
              activeTrigger={{ ...BASE_TRIGGER, kind: "tag", query: "roadmap" }}
              filteredTriggerItems={[]}
              kindLabels={KIND_LABELS}
              onSelectIndex={() => {}}
              triggerIndex={0}
            />
            <OutlineTriggerPopover
              activeTrigger={{ ...BASE_TRIGGER, kind: "blockref", query: "xyz" }}
              filteredTriggerItems={[]}
              kindLabels={KIND_LABELS}
              onSelectIndex={() => {}}
              triggerIndex={0}
            />
          </div>
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    expect(domEnv!.document.body.textContent).toContain("roadmap");
    expect(domEnv!.document.body.textContent).toContain(enUS.outline.blockRefMenuEmpty);
  });

  it("propagates resolveTagColor to the embedded DocumentHoverPreviewCard", async () => {
    const mountRoot = createRoot(domEnv!.container);
    root = mountRoot;
    const taggedDoc: ProseMirrorWorkspaceDocSummary = {
      ...DOC_1,
      tags: ["design"],
    };
    const docsByKey = new Map<string, ProseMirrorWorkspaceDocSummary>([[taggedDoc.id, taggedDoc]]);

    await act(async () => {
      mountRoot.render(
        <InkadeI18nProvider locale="en-US">
          <OutlineTriggerPopover
            activeTrigger={BASE_TRIGGER}
            docsByKey={docsByKey}
            filteredTriggerItems={[
              { type: "at-doc", doc: taggedDoc },
              { type: "tag", tag: "#design" },
            ]}
            kindLabels={KIND_LABELS}
            onSelectIndex={() => {}}
            resolveTagColor={(tag) => (tag.replace(/^#+/, "") === "design" ? "teal" : null)}
            triggerIndex={0}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const pills = [...domEnv!.document.body.querySelectorAll('[data-slot="tag-pill"]')];
    expect(pills.length).toBeGreaterThanOrEqual(2);
    expect(pills.every((p) => p.getAttribute("data-tag-color") === "teal")).toBe(true);
    expect(pills[0]?.textContent).not.toContain("##");
    expect(pills[pills.length - 1]?.className).toContain("h-5");
  });
});

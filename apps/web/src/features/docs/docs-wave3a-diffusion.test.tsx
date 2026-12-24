import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asLinkId,
  asSpaceId,
  asWorkspaceId,
  type EntityLinkRecord,
} from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestSpace,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import {
  renderWithApp,
  type RenderedAppHandle,
} from "../../test-utils/render-with-app.tsx";
import { BacklinksPanel } from "./BacklinksPanel.tsx";
import { DocumentHeaderMenu, type DocumentHeaderMenuProps } from "./DocumentHeaderMenu.tsx";
import { DocumentHeroIdentityControls } from "./DocumentHeroIdentityControls.tsx";
import { DocumentPropertiesGrid } from "./DocumentPropertiesGrid.tsx";
import { InlineDocumentMetaStrip } from "./InlineDocumentMetaStrip.tsx";
import { InspectorOutboundRelationsSection } from "./inspector/InspectorOutboundRelationsSection.tsx";

function makeMenuProps(overrides: Partial<DocumentHeaderMenuProps> = {}): DocumentHeaderMenuProps {
  return {
    doc: makeTestDoc({ version: 1, pinned: false }),
    isReadOnly: false,
    editing: true,
    editorMode: "rich",
    showFormatBar: false,
    isLgUp: true,
    splitMode: "closed",
    syncBacklinks: true,
    shareViewerContext: false,
    activeSpaces: [makeTestSpace()],
    onOpenTypography: () => {},
    onToggleFind: () => {},
    onToggleAgentDiff: () => {},
    onOpenPresentation: () => {},
    onToggleShareViewerContext: () => {},
    onToggleFormatBar: () => {},
    onToggleEditorMode: () => {},
    onToggleReadLock: () => {},
    onOpenDispatch: () => {},
    onToggleSyncBacklinks: () => {},
    onToggleSplitPane: () => {},
    onTogglePin: () => {},
    onMoveSpace: () => {},
    onExportMd: () => {},
    onExportHtml: () => {},
    onExportDocx: () => {},
    onPrintPdf: () => {},
    onTrash: () => {},
    ...overrides,
  };
}

describe("Wave 3A docs menu alignment and zero-width hover actions", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("insets plain DocumentHeaderMenu edit items to align with checkbox rows", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    rendered = await renderWithApp(<DocumentHeaderMenu {...makeMenuProps()} />, {
      container: dom.container,
    });
    const trigger = dom.container.querySelector<HTMLButtonElement>(
      '[data-testid="document-header-more-menu"]',
    );
    expect(trigger).not.toBeNull();
    act(() => {
      trigger?.click();
    });
    const popup = await waitForCondition(
      () => dom.document.body.querySelector<HTMLElement>('[role="menu"]'),
      { label: "document header menu" },
    );
    const items = Array.from(
      popup.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]'),
    );
    const checkedRow = items.find((item) => item.textContent?.includes("Toggle formatting toolbar"));
    const plainEditRow = items.find((item) => item.textContent?.includes("Markdown Source"));
    const plainViewRow = items.find((item) => item.textContent?.includes("Typography & Reading"));
    expect(checkedRow).not.toBeUndefined();
    expect(plainEditRow).not.toBeUndefined();
    expect(plainViewRow).not.toBeUndefined();
    expect(checkedRow?.getAttribute("data-inkade-checkbox-align")).toBe("end");
    expect(plainEditRow?.getAttribute("data-inset")).toBeNull();
    expect(plainEditRow?.className).not.toContain("ps-[var(--cui-popup-item-inset)]");
    expect(plainViewRow?.getAttribute("data-inset")).toBeNull();
  });

  it("only applies meta-strip horizontal fade when overflowing and not at the trailing edge", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const space = makeTestSpace({ id: asSpaceId("spc_meta_fade") });
    const doc = makeTestDoc({
      id: asDocumentId("doc_meta_fade"),
      spaceId: space.id,
      tags: ["design", "research"],
    });
    const client = createTestInkadeClient();
    client.tasks.list = () => Promise.resolve([]);
    client.links.list = () => Promise.resolve([]);
    client.workflows.listStates = () => Promise.resolve([]);
    client.tags.list = () => Promise.resolve([]);
    rendered = await renderWithApp(
      <InlineDocumentMetaStrip
        activeSpaces={[space]}
        doc={doc}
        isReadOnly={false}
        onChangeSpace={() => undefined}
        onToggleAttachments={() => undefined}
        onTogglePropsComposer={() => undefined}
        onUpdateTags={() => undefined}
        spaceSchemaFields={[]}
      />,
      { container: dom.container, client },
    );
    const strip = await waitForCondition(
      () => dom.container.querySelector<HTMLElement>('[data-testid="inline-document-meta-strip"]'),
      { label: "meta strip rendered" },
    );
    expect(strip.className).toContain("inkade-scroll-fade-x");
    expect(strip.getAttribute("data-scroll-fade-x")).toBeNull();

    Object.defineProperty(strip, "scrollWidth", { configurable: true, get: () => 760 });
    Object.defineProperty(strip, "clientWidth", { configurable: true, get: () => 420 });
    Object.defineProperty(strip, "scrollLeft", { configurable: true, writable: true, value: 0 });
    act(() => {
      strip.dispatchEvent(new dom.window.Event("scroll", { bubbles: true }));
    });
    expect(strip.getAttribute("data-scroll-fade-x")).toBe("right");

    strip.scrollLeft = 340;
    act(() => {
      strip.dispatchEvent(new dom.window.Event("scroll", { bubbles: true }));
    });
    expect(strip.getAttribute("data-scroll-fade-x")).toBeNull();
  });

  it("overlays property delete buttons without stealing value width and still deletes", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const doc = makeTestDoc({ id: asDocumentId("doc_prop_overlay"), properties: { color: "blue" } });
    let nextProps: Record<string, unknown> | null | undefined;
    rendered = await renderWithApp(
      <DocumentPropertiesGrid
        addComposerOpen={true}
        doc={doc}
        isReadOnly={false}
        onAddComposerOpenChange={() => undefined}
        onUpdateProps={(next) => {
          nextProps = next;
        }}
        schemaFields={[]}
        workspaceDocs={[]}
      />,
      { container: dom.container },
    );
    const deleteBtn = dom.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove property color"]',
    );
    expect(deleteBtn).not.toBeUndefined();
    expect(deleteBtn?.className).toContain("shrink-0");
    expect(deleteBtn?.className).not.toContain("absolute");
    expect(deleteBtn?.className).not.toContain("bg-gradient-to-l");
    expect(deleteBtn?.className).toContain("md:hidden");
    expect(deleteBtn?.parentElement?.className).toContain("relative");
    act(() => {
      deleteBtn?.click();
    });
    expect(nextProps).toBeNull();
  });

  it("reserves inline slots for BacklinksPanel and outbound relation arrows without overlapping text", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const srcDoc = makeTestDoc({
      id: asDocumentId("doc_backlink_src"),
      title: "Source Note",
      spaceId: asSpaceId("spc_backlinks"),
    });
    const links: EntityLinkRecord[] = [
      {
        id: asLinkId("lnk_backlink_overlay"),
        workspaceId: asWorkspaceId("ws_default"),
        srcType: "document",
        srcId: srcDoc.id,
        srcSpaceId: srcDoc.spaceId,
        dstType: "document",
        dstId: asDocumentId("doc_target"),
        dstSpaceId: srcDoc.spaceId,
        dstUnresolvedKey: null,
        relationKind: "wikilink",
        anchor: { anchorText: "See Target", contextSnippet: "Context snippet" },
        reanchorStatus: "anchored",
        version: 1,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
      },
    ];
    rendered = await renderWithApp(
      <div>
        <BacklinksPanel links={links} onNavigate={() => undefined} sourceDocuments={[srcDoc]} />
        <InspectorOutboundRelationsSection
          onNavigateDoc={() => undefined}
          outboundRelations={[
            {
              key: "rel_overlay",
              targetId: asDocumentId("doc_target_2"),
              title: "Outbound Target",
              kind: "article",
              label: "related",
            },
          ]}
        />
      </div>,
      { container: dom.container },
    );
    const backlinkButton = dom.container.querySelector<HTMLButtonElement>("button.group");
    expect(backlinkButton).not.toBeNull();
    const backlinkArrow = backlinkButton?.querySelector<HTMLElement>('[data-slot="backlink-arrow-overlay"]');
    expect(backlinkArrow?.className).toContain("shrink-0");
    expect(backlinkArrow?.className).not.toContain("absolute");
    expect(backlinkArrow?.className).not.toContain("bg-gradient-to-l");
    expect(backlinkArrow?.className).toContain("hidden");
    expect(backlinkArrow?.className).toContain("group-hover:inline-flex");
    expect(backlinkArrow?.className).toContain("[@media(hover:none)]:inline-flex");

    const relationButton = Array.from(dom.container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.includes("Outbound Target"),
    );
    expect(relationButton).not.toBeNull();
    const relationArrow = relationButton?.querySelector("span.shrink-0 > svg");
    expect(relationArrow?.getAttribute("class")).not.toContain("absolute");
    expect(relationArrow?.getAttribute("class")).toContain("shrink-0");
    expect(relationArrow?.getAttribute("class")).toContain("opacity-0");
    expect(relationArrow?.getAttribute("class")).toContain("[@media(hover:none)]:opacity-100");
  });

  it("renders DocumentHeroIdentityControls clear-status button centered inside a straight separator", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    let clearedStatus: unknown = "unchanged";
    const doc = makeTestDoc({
      id: asDocumentId("doc_status_clear"),
      docStatus: "active",
    });
    rendered = await renderWithApp(
      <DocumentHeroIdentityControls
        doc={doc}
        isReadOnly={false}
        onUpdateIdentity={(patch) => {
          clearedStatus = patch.docStatus;
        }}
      />,
      { container: dom.container },
    );
    const trigger = dom.container.querySelector<HTMLButtonElement>('[data-testid="doc-hero-status-trigger"]');
    expect(trigger).not.toBeNull();
    act(() => {
      trigger?.click();
    });
    const clearBtn = await waitForCondition(
      () => dom.document.body.querySelector<HTMLButtonElement>('[data-testid="doc-hero-clear-status-btn"]'),
      { label: "clear status button" },
    );
    const btnClasses = clearBtn.className.split(/\s+/);
    expect(btnClasses).not.toContain("border-t");
    expect(btnClasses).not.toContain("pt-1.5");
    const wrapperClasses = (clearBtn.parentElement?.className ?? "").split(/\s+/);
    expect(wrapperClasses).toContain("border-t");
    expect(wrapperClasses.some((cls) => cls.startsWith("rounded"))).toBe(false);
    act(() => {
      clearBtn.click();
    });
    expect(clearedStatus).toBeNull();
  });
});

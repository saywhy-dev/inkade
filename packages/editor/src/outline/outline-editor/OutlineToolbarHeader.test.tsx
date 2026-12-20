import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { asOutlineNodeId } from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { renderToStaticMarkup } from "react-dom/server";
import { OutlineToolbarHeader } from "./OutlineToolbarHeader.tsx";

const BASE_PROPS = {
  breadcrumbs: [],
  hideRootBreadcrumbTitle: false,
  readOnly: false,
  canUndo: true,
  canRedo: false,
  showHistoryActions: true,
  hasBatchCollapse: true,
  onSelectBreadcrumb: () => undefined,
  onUndo: () => undefined,
  onRedo: () => undefined,
  onOutdent: () => undefined,
  onIndent: () => undefined,
  onExpandAll: () => undefined,
  onCollapseAll: () => undefined,
  onAddRootNode: () => undefined,
};

describe("OutlineToolbarHeader calm mode", () => {
  beforeAll(() => {
    initInkadeI18n("zh-CN");
  });

  afterAll(() => {
    initInkadeI18n("zh-CN");
  });

  it("renders the Daily section title without a second full-width hairline", () => {
    const html = renderToStaticMarkup(
      <OutlineToolbarHeader
        {...BASE_PROPS}
        borderless
        sectionTitle="今日笔记"
      />,
    );

    expect(html).toContain('data-outline-section-header="true"');
    expect(html).toContain("今日笔记");
    expect(html).toContain('aria-label="撤销"');
    expect(html).toContain('aria-label="重做"');
    expect(html).toContain('aria-label="展开全部节点"');
    expect(html).toContain('aria-label="折叠全部节点"');
    expect(html).toContain('aria-label="新建节点"');
    expect(html).not.toContain("border-b");
    expect(html).not.toContain("flex-wrap");
  });

  it("keeps breadcrumbs inside a bordered toolbar when borderless is off", () => {
    const html = renderToStaticMarkup(
      <OutlineToolbarHeader
        {...BASE_PROPS}
        breadcrumbs={[
          { id: "__root__", label: "Daily" },
          { id: asOutlineNodeId("node_1"), label: "Current node" },
        ]}
        sectionTitle="今日笔记"
      />,
    );

    expect(html).toContain("Daily");
    expect(html).toContain("Current node");
    expect(html).toContain("border-b border-border/50");
    expect(html).not.toContain('data-outline-section-header="true"');
  });
});

describe("OutlineToolbarHeader hit targets", () => {
  beforeAll(() => {
    initInkadeI18n("zh-CN");
  });

  afterAll(() => {
    initInkadeI18n("zh-CN");
  });

  it("uses comfortable icon-sm buttons for high-frequency outline toolbar actions", () => {
    const html = renderToStaticMarkup(
      <OutlineToolbarHeader {...BASE_PROPS} borderless sectionTitle="今日笔记" />,
    );
    for (const label of ["撤销", "重做", "展开全部节点", "折叠全部节点", "新建节点"]) {
      const match = html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`));
      expect(match, `button ${label}`).not.toBeNull();
      expect(match?.[0]).toContain('data-inkade-size="icon-sm"');
      expect(match?.[0]).toContain('data-icon-only="true"');
    }
  });
});

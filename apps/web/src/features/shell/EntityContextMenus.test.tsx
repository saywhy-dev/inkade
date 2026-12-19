import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  asWorkspaceId,
  type WorkspaceGraphNode,
} from "@inkade/core";
import { initInkadeI18n, t } from "@inkade/i18n";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { makeTestDoc, makeTestNode, makeTestProject, makeTestSpace } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { buildDailyOutlineNodeContextMenuEntries } from "../daily/daily-node-context-menu-entries.tsx";
import type { EntityActionSpec } from "./entity-actions.ts";
import { EntityAnchoredMenu, EntityContextMenu, EntityMoreActionsMenu } from "./EntityContextMenu.tsx";
import {
  buildDocumentContextMenuEntries,
  buildGraphNodeContextMenuEntries,
  buildInboxContextMenuEntries,
  buildProjectContextMenuEntries,
  buildSpaceContextMenuEntries,
  buildTaskContextMenuEntries,
  buildTrashDocumentContextMenuEntries,
} from "./EntityContextMenus.tsx";
import { formatAppHotkeyChord } from "./app-hotkeys.ts";

function flattenActionItems(entries: readonly EntityActionSpec[]): Extract<EntityActionSpec, { kind: "item" }>[] {
  const out: Extract<EntityActionSpec, { kind: "item" }>[] = [];
  for (const entry of entries) {
    if (entry.kind === "item") out.push(entry);
    else if (entry.kind === "sub" || entry.kind === "group") out.push(...flattenActionItems(entry.items));
  }
  return out;
}

describe("Unified EntityActionSpec & Context Menus", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("drops phantom menu shortcuts across document/space/daily/task specs and derives real chords from registry", () => {
    initInkadeI18n("en-US");
    const space = makeTestSpace({ id: asSpaceId("spc_1"), name: "Main" });
    const doc = makeTestDoc({ id: asDocumentId("doc_1"), spaceId: space.id, title: "Spec" });
    const noop = (): void => undefined;

    const docListItems = flattenActionItems(
      buildDocumentContextMenuEntries(
        {
          doc,
          spaces: [space],
          canSplit: true,
          onOpen: noop,
          onOpenSplit: noop,
          onManageTags: noop,
          onDispatchAde: noop,
          onTrash: noop,
        },
        t,
      ),
    );
    expect(docListItems.find((item) => item.id === "open")?.shortcutId).toBeUndefined();
    expect(docListItems.find((item) => item.id === "open-split")?.shortcutId).toBeUndefined();
    expect(docListItems.find((item) => item.id === "tags")?.shortcutId).toBeUndefined();
    expect(docListItems.find((item) => item.id === "dispatch-ade")?.shortcutId).toBeUndefined();

    const docGridItems = flattenActionItems(
      buildDocumentContextMenuEntries(
        {
          doc,
          spaces: [space],
          enableOpenShortcut: true,
          onOpen: noop,
        },
        t,
      ),
    );
    expect(docGridItems.find((item) => item.id === "open")?.shortcutId).toBe("library-open");
    expect(formatAppHotkeyChord("library-open", { platform: "mac" })).toBe("↵");

    const spaceItems = flattenActionItems(
      buildSpaceContextMenuEntries({ space, onCreateDoc: noop, onEditSpace: noop }, t),
    );
    expect(spaceItems.every((item) => item.shortcutId === undefined)).toBe(true);

    const node = makeTestNode({
      id: asOutlineNodeId("n_plain"),
      documentId: doc.id,
      orderKey: "a0",
      contentMarkdown: "Plain",
      checked: null,
    });
    const dailyItems = flattenActionItems(
      buildDailyOutlineNodeContextMenuEntries(
        {
          node,
          activeNodes: [node],
          focusRootId: null,
          isReadOnly: false,
          onToggleComplete: noop,
          onConvertToTodo: noop,
          onOpenDetails: noop,
          onZoomIn: noop,
          onIndent: noop,
          onOutdent: noop,
          onCopyBlockLink: noop,
          onConvertToDoc: noop,
          onDispatchAde: noop,
          onDelete: noop,
        },
        t,
      ),
    );
    expect(dailyItems.find((item) => item.id === "convert-todo")?.shortcutId).toBe("outline-toggle-todo");
    expect(dailyItems.find((item) => item.id === "indent")?.shortcutId).toBe("outline-tab");
    expect(dailyItems.find((item) => item.id === "outdent")?.shortcutId).toBe("outline-shift-tab");
    expect(dailyItems.find((item) => item.id === "dispatch-ade")?.shortcutId).toBeUndefined();

    const taskCardItems = flattenActionItems(
      buildTaskContextMenuEntries(
        { completed: false, onToggleComplete: noop, onOpenDetails: noop, onDispatchAde: noop },
        t,
      ),
    );
    expect(taskCardItems.find((item) => item.id === "toggle-complete")?.shortcutId).toBe("tasks-toggle-complete");
    expect(taskCardItems.find((item) => item.id === "open-details")?.shortcutId).toBe("tasks-open-details");
    expect(taskCardItems.find((item) => item.id === "dispatch-ade")?.shortcutId).toBe("tasks-dispatch");

    const embeddedTaskItems = flattenActionItems(
      buildTaskContextMenuEntries(
        {
          completed: false,
          disableShortcutHints: true,
          onToggleComplete: noop,
          onOpenDetails: noop,
          onDispatchAde: noop,
        },
        t,
      ),
    );
    expect(embeddedTaskItems.every((item) => item.shortcutId === undefined)).toBe(true);
  });

  it("renders ContextMenu, EntityMoreActionsMenu, and EntityAnchoredMenu from the unified EntityActionSpec list", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    initInkadeI18n("en-US");

    const staticMarkup = renderToStaticMarkup(
      <EntityContextMenu items={buildInboxContextMenuEntries({ onToggleUnread: () => {}, onTrash: () => {} }, t)}>
        <div>row</div>
      </EntityContextMenu>,
    );
    expect(staticMarkup).toContain("row");

    let archived = false;
    let inspected = false;
    const project = makeTestProject({
      id: asProjectId("prj_ctx"),
      spaceId: asSpaceId("spc_1"),
      name: "Menu Project",
      keyPrefix: "MNU",
    });
    const projectItems = buildProjectContextMenuEntries(
      {
        project,
        onOpen: () => {},
        onToggleArchive: () => {
          archived = true;
        },
        onDelete: () => {},
      },
      t,
    );
    expect(projectItems.map((e) => e.id)).toContain("delete-project");

    const trashItems = buildTrashDocumentContextMenuEntries(
      {
        canHardDelete: true,
        isDeleting: false,
        isRestoring: false,
        onRestore: () => {},
        onRequestHardDelete: () => {},
      },
      t,
    );
    expect(trashItems.find((e) => e.id === "hard-delete-doc")?.kind).toBe("item");

    const graphNode: Pick<WorkspaceGraphNode, "id" | "entityType"> = {
      id: "doc_1",
      entityType: "document",
    };
    const graphItems = buildGraphNodeContextMenuEntries(
      {
        node: graphNode,
        onInspectNode: () => {
          inspected = true;
        },
        onOpenPrimary: () => {},
        onOpenSplit: () => {},
        onCopyLink: () => {},
      },
      t,
    );
    const inboxItems = buildInboxContextMenuEntries(
      {
        onToggleUnread: () => {},
        onConvertToArticle: () => {},
        onDispatchAde: () => {},
        onTrash: () => {},
      },
      t,
    );

    rendered = await renderWithApp(
      <div>
        <EntityMoreActionsMenu items={inboxItems} label="More actions" testId="unified-more-trigger" />
        <EntityAnchoredMenu
          anchor={{ x: 120, y: 180 }}
          items={graphItems}
          onClose={() => {}}
          testId="graph-anchored-menu-test"
        />
      </div>,
      { container: dom.container },
    );

    const graphPopup = await waitForCondition(
      () => dom.document.querySelector('[data-testid="graph-anchored-menu-test"]'),
      { label: "anchored graph menu opened" },
    );
    const inspectItem = Array.from(graphPopup.querySelectorAll('[role="menuitem"]')).find((el) =>
      el.textContent?.includes(t("common.contextOpenDetails")),
    );
    expect(inspectItem).toBeDefined();
    act(() => {
      inspectItem?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(inspected).toBe(true);

    const moreTrigger = dom.container.querySelector<HTMLButtonElement>('[data-testid="unified-more-trigger"]');
    expect(moreTrigger).not.toBeNull();
    act(() => {
      moreTrigger?.click();
    });
    const morePopup = await waitForCondition(
      () =>
        Array.from(dom.document.querySelectorAll('[role="menu"]')).find((menu) =>
          menu.textContent?.includes(t("inbox.convertToArticle")),
        ) ?? null,
      { label: "unified more menu opened" },
    );
    expect(morePopup.textContent).toContain(formatAppHotkeyChord("inbox-convert-article", { platform: "mac" }));
    expect(morePopup.textContent).toContain(formatAppHotkeyChord("inbox-dispatch", { platform: "mac" }));
    expect(morePopup.textContent).toContain(formatAppHotkeyChord("inbox-trash", { platform: "mac" }));
    const dangerItem = morePopup.querySelector('[data-tone="danger"]');
    expect(dangerItem).not.toBeNull();
    expect(dangerItem?.textContent).toContain(t("inbox.trashAria"));

    void archived;
    void asWorkspaceId;
  });

  it("renders mixed checked and unchecked menu items without leading group inset and with trailing right checkmarks (#5)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    initInkadeI18n("en-US");
    const mixedItems: EntityActionSpec[] = [
      {
        kind: "group",
        id: "mixed-group",
        items: [
          { kind: "item", id: "opt-checked", label: "Show Completed", checked: true, onSelect: () => {} },
          { kind: "item", id: "opt-plain", label: "Open Settings", onSelect: () => {} },
        ],
      },
    ];

    rendered = await renderWithApp(
      <EntityMoreActionsMenu items={mixedItems} label="Mixed menu" testId="mixed-menu-trigger" />,
      { container: dom.container },
    );
    const trigger = dom.container.querySelector<HTMLButtonElement>('[data-testid="mixed-menu-trigger"]')!;
    await act(async () => {
      trigger.click();
      await Promise.resolve();
    });
    const menu = await waitForCondition(
      () => dom.document.querySelector('[role="menu"]'),
      { label: "mixed menu opened" },
    );
    const checkedItem = menu.querySelector<HTMLElement>('[data-slot="checkbox-item"]');
    const plainItem = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) =>
      el.textContent?.includes("Open Settings"),
    );
    expect(checkedItem?.getAttribute("data-inkade-checkbox-align")).toBe("end");
    expect(plainItem?.hasAttribute("data-inset")).toBe(false);
    expect(plainItem?.className).not.toContain("--cui-popup-item-inset");
  });
});

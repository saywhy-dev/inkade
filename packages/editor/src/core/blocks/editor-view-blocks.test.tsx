import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId, type ViewQueryResponse } from "@inkade/core";
import { initInkadeI18n, InkadeI18nProvider } from "@inkade/i18n";
import { Editor } from "@tiptap/react";
import { TableKit } from "@tiptap/extension-table";
import { MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { act, Profiler } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { InkadeCodeBlockExtension } from "../../article/extensions/code-block.ts";
import { InkadeTableCell, InkadeTableHeader } from "../../article/extensions/create-extensions.ts";
import { InkadeViewExtension } from "../../article/extensions/inkade-view.ts";
import {
  alignActiveTableColumn,
  computeActiveColumnNumericStats,
  extractActiveTableMatrix,
  formatMatrixAsCsv,
  formatMatrixAsGfmMarkdown,
  sortTableByActiveColumn,
  toggleActiveRowHighlight,
} from "../../article/menus/table-actions.ts";
import { installEditorDomEnv, waitForCondition } from "../../test-utils/dom-env.ts";
import { InkadeViewBlock } from "./InkadeViewBlock.tsx";

beforeAll(() => {
  initInkadeI18n("en-US");
});
afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("Phase 42 UI: InkadeView extension, InkadeViewBlock & TableFloatingToolbar actions", () => {
  it("parses and serializes ```inkade-view``` fenced blocks cleanly ahead of CodeBlock", () => {
    const manager = new MarkdownManager({
      extensions: [
        StarterKit.configure({ codeBlock: false }),
        InkadeViewExtension,
        InkadeCodeBlockExtension,
      ],
    });

    const input = [
      "# Team Tracker",
      "",
      "```inkade-view",
      "mode: board",
      "spaceId: spc_research",
      "groupBy: status",
      "limit: 20",
      "```",
    ].join("\n");

    const parsed = manager.parse(input);
    expect(parsed.content?.some((node) => node.type === "inkadeView")).toBe(true);
    const serialized = manager.serialize(parsed);
    expect(serialized).toContain("```inkade-view\nmode: board\nspaceId: spc_research");
    expect(serialized).not.toContain("\\`\\`\\`");
  });

  it("renders InkadeViewBlock table, numeric footer, and invalid YAML fallback safely", () => {
    const snapshot: ViewQueryResponse = {
      documents: [
        {
          id: asDocumentId("doc_1"),
          workspaceId: asWorkspaceId("ws_default"),
          spaceId: asSpaceId("spc_research"),
          kind: "article",
          visibility: "user",
          trustTier: "owner_authored",
          ownerAttestedAt: null,
          ownerAttestedBy: null,
          ownerAttestedHash: null,
          triage: null,
          title: "Phase 42 Spec",
          icon: null,
          docStatus: null,
          slug: "phase-42-spec",
          dailyDate: null,
          excerpt: "Enterprise Table & Board",
          tags: ["v6"],
          sourceUrl: null,
          sourceMeta: null,
          properties: { status: "done", budget: 3500 },
          version: 1,
          pinned: false,
          unreadAgentUpdate: false,
          lastEditedByType: "human",
          trashedAt: null,
          trashGeneration: null,
          createdAt: "2026-11-25T00:00:00.000Z",
          updatedAt: "2026-11-25T10:00:00.000Z",
          publicShareToken: "tok_pub_1",
        },
      ],
      totalCount: 1,
      limit: 20,
      offset: 0,
      schemaFields: [
        {
          key: "status",
          label: "Status",
          type: "select",
          options: [{ value: "done", label: "Done", color: "emerald" }],
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
        {
          key: "budget",
          label: "Budget",
          type: "number",
          options: [],
          numberFormat: "currency",
          numberUnit: "USD",
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
      ],
      numericAggregates: [{ field: "budget", count: 1, sum: 3500, avg: 3500 }],
    };

    const html = renderToStaticMarkup(
      <InkadeI18nProvider>
        <InkadeViewBlock
          embeddedSnapshot={snapshot}
          rawYaml={"mode: table\ncolumns:\n  - title\n  - status\n  - budget"}
          spaces={[{ id: asSpaceId("spc_research"), name: "Research", color: "indigo", icon: "Book" }]}
        />
      </InkadeI18nProvider>,
    );
    expect(html).toContain("inkade-view-block");
    expect(html).toContain("Phase 42 Spec");
    expect(html).toContain("Done");
    expect(html).toContain("3500 USD");

    const badHtml = renderToStaticMarkup(
      <InkadeI18nProvider>
        <InkadeViewBlock rawYaml="- not: [valid" />
      </InkadeI18nProvider>,
    );
    expect(badHtml).toContain("inkade-view-invalid");
  });

  it("renders fixed-height skeleton synchronously before async query resolves and keeps local rows visible inside bounded ScrollArea", async () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    let resolveQuery!: (res: ViewQueryResponse) => void;
    const pendingQuery = () =>
      new Promise<ViewQueryResponse>((resolve) => {
        resolveQuery = resolve;
      });
    const localDoc = {
      id: asDocumentId("doc_local_1"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: asSpaceId("spc_research"),
      kind: "article" as const,
      title: "Replica Primed Row",
      slug: "replica-primed-row",
      dailyDate: null,
      excerpt: "Available locally",
      tags: [],
      properties: {},
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human" as const,
      trashedAt: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-05T00:00:00.000Z",
    };

    const ssrDefaultSkeleton = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <InkadeViewBlock onQueryInkadeView={() => new Promise(() => {})} rawYaml="mode: table" />
      </InkadeI18nProvider>,
    );
    expect(ssrDefaultSkeleton).toContain('data-testid="inkade-view-loading-skeleton"');
    expect(ssrDefaultSkeleton).toContain("h-[24rem]");
    expect(ssrDefaultSkeleton).not.toContain("No matching documents");

    const ssrShortSkeleton = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <InkadeViewBlock onQueryInkadeView={() => new Promise(() => {})} rawYaml={"mode: table\nlimit: 5"} />
      </InkadeI18nProvider>,
    );
    expect(ssrShortSkeleton).toContain('data-testid="inkade-view-loading-skeleton"');
    expect(ssrShortSkeleton).toContain("h-[12rem]");

    const root = createRoot(env.container);
    try {
      await act(async () => {
        root.render(
          <InkadeI18nProvider locale="en-US">
            <InkadeViewBlock
              onQueryInkadeView={pendingQuery}
              rawYaml={"mode: table\nspaceId: spc_research"}
              workspaceDocs={[localDoc]}
            />
          </InkadeI18nProvider>,
        );
        await Promise.resolve();
      });

      const block = env.container.querySelector('[data-testid="inkade-view-block"]');
      expect(block?.getAttribute("data-view-loading")).toBe("true");
      expect(block?.querySelector('[aria-busy="true"]')).not.toBeNull();
      expect(env.container.querySelector('[data-testid="inkade-view-loading-skeleton"]')).toBeNull();
      expect(env.container.textContent).toContain("Replica Primed Row");

      await act(async () => {
        resolveQuery({
          documents: [{
            ...localDoc,
            visibility: "user",
            trustTier: "owner_authored",
            ownerAttestedAt: null,
            ownerAttestedBy: null,
            ownerAttestedHash: null,
            triage: null,
            icon: null,
            docStatus: null,
            sourceUrl: null,
            sourceMeta: null,
            trashGeneration: null,
            publicShareToken: null,
          }],
          totalCount: 1,
          limit: 24,
          offset: 0,
          schemaFields: [],
          numericAggregates: [],
        });
        await Promise.resolve();
      });
      await waitForCondition(
        () =>
          env.container
            .querySelector('[data-testid="inkade-view-block"]')
            ?.getAttribute("data-view-loading") === "false",
        { label: "InkadeViewBlock finished loading" },
      );
      expect(env.container.textContent).toContain("Replica Primed Row");
    } finally {
      act(() => {
        root.unmount();
      });
      env.cleanup();
      initInkadeI18n("en-US");
    }
  });

  it("mounts InkadeViewBlock in table mode without triggering TanStack Table v8 microtask commit storms", async () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    const response: ViewQueryResponse = {
      documents: [
        {
          id: asDocumentId("doc_live_1"),
          workspaceId: asWorkspaceId("ws_default"),
          spaceId: asSpaceId("spc_research"),
          kind: "article",
          visibility: "user",
          trustTier: "owner_authored",
          ownerAttestedAt: null,
          ownerAttestedBy: null,
          ownerAttestedHash: null,
          triage: null,
          title: "Stable Table Doc",
          icon: null,
          docStatus: null,
          slug: "stable-table-doc",
          dailyDate: null,
          excerpt: "Should settle in <= 6 commits",
          tags: ["perf"],
          sourceUrl: null,
          sourceMeta: null,
          properties: { status: "done" },
          version: 1,
          pinned: false,
          unreadAgentUpdate: false,
          lastEditedByType: "human",
          trashedAt: null,
          trashGeneration: null,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-05T00:00:00.000Z",
          publicShareToken: null,
        },
      ],
      totalCount: 1,
      limit: 20,
      offset: 0,
      schemaFields: [],
      numericAggregates: [],
    };

    let commitCount = 0;
    const root = createRoot(env.container);
    try {
      await act(async () => {
        root.render(
          <InkadeI18nProvider locale="en-US">
            <Profiler
              id="inkade-view-table-stability"
              onRender={() => {
                commitCount += 1;
              }}
            >
              <InkadeViewBlock
                onQueryInkadeView={() => Promise.resolve(response)}
                rawYaml={"mode: table\nlimit: 10"}
              />
            </Profiler>
          </InkadeI18nProvider>,
        );
        await Promise.resolve();
      });

      await waitForCondition(() => env.container.textContent?.includes("Stable Table Doc"), {
        label: "InkadeViewBlock table row rendered",
      });
      // Drain extra microtask turns to ensure no TanStack Table v8 resetPageIndex feedback loop fires.
      for (let i = 0; i < 12; i += 1) {
        await Promise.resolve();
      }
      expect(env.container.textContent).toContain("Stable Table Doc");
      expect(commitCount).toBeGreaterThan(0);
      expect(commitCount).toBeLessThanOrEqual(6);
    } finally {
      act(() => {
        root.unmount();
      });
      env.cleanup();
      initInkadeI18n("en-US");
    }
  });

  it("sorts, aligns, highlights, summarizes numeric columns, and exports Markdown/CSV on ProseMirror tables", () => {
    const env = installEditorDomEnv({
      html: "<!doctype html><body><div id='editor'></div></body>",
      locale: "en-US",
    });

    try {
      const mount = env.document.getElementById("editor");
      const editor = new Editor({
        element: mount,
        extensions: [
          StarterKit,
          TableKit.configure({
            tableCell: false,
            tableHeader: false,
          }),
          InkadeTableCell,
          InkadeTableHeader,
        ],
        content:
          "<table><tr><th>Item</th><th>Cost</th></tr><tr><td>Bravo</td><td>200</td></tr><tr><td>Alpha</td><td>50</td></tr></table>",
      });

      try {
        // Position selection inside second column ("Cost" / "200")
        let costCellPos = -1;
        editor.state.doc.descendants((node, pos) => {
          if (
            costCellPos === -1 &&
            (node.type.name === "tableCell" || node.type.name === "tableHeader") &&
            node.textContent === "200"
          ) {
            costCellPos = pos + 2;
          }
        });
        expect(costCellPos).toBeGreaterThan(0);
        editor.commands.setTextSelection(costCellPos);

        const stats = computeActiveColumnNumericStats(editor);
        expect(stats).toEqual({ count: 2, sum: 250, avg: 125 });

        expect(sortTableByActiveColumn(editor, "asc")).toBe(true);
        const afterSortAsc = extractActiveTableMatrix(editor);
        expect(afterSortAsc).toEqual([
          ["Item", "Cost"],
          ["Alpha", "50"],
          ["Bravo", "200"],
        ]);

        expect(alignActiveTableColumn(editor, "right")).toBe(true);
        expect(toggleActiveRowHighlight(editor)).toBe(true);
        const html = editor.getHTML();
        expect(html).toContain('data-align="right"');
        expect(html).toContain("data-highlight-color=");

        const md = formatMatrixAsGfmMarkdown(afterSortAsc);
        expect(md).toContain("| Item | Cost |");
        expect(md).toContain("| Alpha | 50 |");

        const csv = formatMatrixAsCsv(afterSortAsc);
        expect(csv).toContain("Item,Cost");
        expect(csv).toContain("Alpha,50");
      } finally {
        editor.destroy();
      }
    } finally {
      env.cleanup();
      initInkadeI18n("en-US");
    }
  });
});

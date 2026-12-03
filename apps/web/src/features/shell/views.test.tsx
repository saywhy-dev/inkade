import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { asDocumentId } from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { createInkadeClient } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { ToastProvider } from "@inkade/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { DailyOutlineView } from "../daily/DailyOutlineView.tsx";
import { DocumentDetailView } from "../docs/DocumentDetailView.tsx";
import { DocumentListView } from "../library/DocumentListView.tsx";
import { InboxView } from "../inbox/InboxView.tsx";
import {
  clearUnsavedNavigationBlocker,
  getUnsavedNavigationBlocker,
  setUnsavedNavigationBlocker,
} from "./workspace-shell-store.ts";
import { useUnsavedChangesBlocker } from "./navigation.ts";
import { SpaceTreeView } from "./SpaceTreeView.tsx";
import { TasksView } from "../tasks/TasksView.tsx";
import { ThreadsView } from "../threads/ThreadsView.tsx";

describe("apps/web feature views host-agnostic rendering", () => {
  it("apps/web package.json has zero host-specific ADE dependencies", () => {
    const pkgPath = join(import.meta.dir, "..", "..", "..", "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    const depNames = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}),
    ];
    expect(depNames.some((d) => /bb|paseo|cindy/i.test(d))).toBe(false);
  });

  it("renders all 7 exported views directly with no router or provider shim", () => {
    initInkadeI18n();
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          staleTime: Number.POSITIVE_INFINITY,
        },
      },
    });
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:0",
      fetch: () => Promise.resolve(new Response("[]", { status: 200 })),
    });

    const views = [
      <SpaceTreeView key="space-tree" spaces={[]} />,
      <DocumentListView key="doc-list" />,
      <DocumentDetailView documentId={asDocumentId("doc_test")} key="doc-detail" />,
      <DailyOutlineView date="2026-11-25" key="daily" />,
      <InboxView key="inbox" />,
      <TasksView key="tasks" />,
      <ThreadsView key="threads" />,
    ];

    for (const view of views) {
      const html = renderToStaticMarkup(
        <InkadeI18nProvider>
          <QueryClientProvider client={queryClient}>
            <ToastProvider>
              <InkadeSdkProvider client={client}>{view}</InkadeSdkProvider>
            </ToastProvider>
          </QueryClientProvider>
        </InkadeI18nProvider>,
      );
      expect(typeof html).toBe("string");
      expect(html.length).toBeGreaterThan(0);
    }
  });

  it("renders useUnsavedChangesBlocker unconditionally and tracks blocker store state", () => {
    function BlockerProbe({
      shouldBlock,
      onSaveAndLeave,
    }: {
      readonly shouldBlock: boolean;
      readonly onSaveAndLeave?: (() => Promise<boolean>) | undefined;
    }) {
      useUnsavedChangesBlocker(shouldBlock, "unsaved", {
        onSaveAndLeave,
      });
      return <span>ok</span>;
    }

    const saveFn = () => Promise.resolve(true);
    expect(renderToStaticMarkup(<BlockerProbe onSaveAndLeave={saveFn} shouldBlock />)).toContain(
      "ok",
    );
    clearUnsavedNavigationBlocker();
    setUnsavedNavigationBlocker({
      shouldBlock: true,
      confirmMessage: "unsaved",
      options: { onSaveAndLeave: saveFn },
    });
    expect(getUnsavedNavigationBlocker().shouldBlock).toBe(true);
    expect(getUnsavedNavigationBlocker().confirmMessage).toBe("unsaved");
    expect(typeof getUnsavedNavigationBlocker().options?.onSaveAndLeave).toBe("function");
    clearUnsavedNavigationBlocker();
    expect(getUnsavedNavigationBlocker().shouldBlock).toBe(false);
  });
});

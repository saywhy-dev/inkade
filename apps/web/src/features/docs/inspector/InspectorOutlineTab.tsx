import {
  extractToc,
  stripLeadingDuplicateTitle,
  stripMarkdownSpeakerNotes,
  type DocumentRecord,
  type OutlineNode,
  type TocEntry,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeOutlineNodes, useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, TabsPanel, cn } from "@inkade/ui";
import { ListIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";

export interface InspectorOutlineTabProps {
  readonly doc: DocumentRecord;
}

function scrollHeadingInCanvas(entry: TocEntry, index: number): void {
  if (typeof document === "undefined") return;
  const canvas = document.querySelector<HTMLElement>('[data-slot="document-canvas"]') ?? document.body;
  const escapedSlug = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(entry.slug) : entry.slug;
  const byId = canvas.querySelector<HTMLElement>(`#${escapedSlug}`);
  if (byId) {
    byId.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  const headings = canvas.querySelectorAll<HTMLElement>(
    ".inkade-prose h1, .inkade-prose h2, .inkade-prose h3, .inkade-prose h4, .inkade-prose h5, .inkade-prose h6",
  );
  const byIndex = headings[index] ?? Array.from(headings).find((el) => el.textContent?.trim() === entry.text);
  byIndex?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function scrollOutlineNodeInCanvas(nodeId: string): void {
  if (typeof document === "undefined") return;
  const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(nodeId) : nodeId;
  const el = document.querySelector<HTMLElement>(`[data-node-id="${escaped}"]`);
  el?.scrollIntoView({ behavior: "smooth", block: "center" });
}

function OutlineRootNodesList({
  documentId,
}: {
  readonly documentId: DocumentRecord["id"];
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const nodesQuery = useInkadeOutlineNodes(documentId);
  const rootNodes = useMemo<readonly OutlineNode[]>(
    () =>
      (nodesQuery.data ?? [])
        .filter((n) => n.parentNodeId === null && n.contentText.trim().length > 0)
        .slice(0, 60),
    [nodesQuery.data],
  );

  if (rootNodes.length === 0) {
    return (
      <Empty className="py-6" density="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon"><ListIcon /></EmptyMedia>
          <EmptyDescription>{t("reader.sidebarOutlineEmpty")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <nav aria-label={t("reader.sidebarOutlineTitle")} className="flex flex-col gap-0.5">
      {rootNodes.map((node) => (
        <button
          className="w-full cursor-pointer truncate rounded-md px-2 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
          key={node.id}
          onClick={() => scrollOutlineNodeInCanvas(node.id)}
          type="button"
        >
          {node.contentText}
        </button>
      ))}
    </nav>
  );
}

export function InspectorOutlineTab({ doc }: InspectorOutlineTabProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const sdkCtx = useOptionalInkadeSdkContext();
  const toc = useMemo(
    () => extractToc(stripLeadingDuplicateTitle(stripMarkdownSpeakerNotes(doc.contentMarkdown), doc.title)),
    [doc.contentMarkdown, doc.title],
  );

  return (
    <TabsPanel className="flex flex-col gap-3" data-testid="inspector-outline-panel" value="outline">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {t("reader.sidebarOutlineTitle")}
        </span>
        {toc.length > 0 ? (
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{toc.length}</span>
        ) : null}
      </div>
      {toc.length > 0 ? (
        <nav aria-label={t("reader.sidebarOutlineTitle")} className="flex flex-col gap-0.5">
          {toc.map((entry, idx) => (
            <button
              className={cn(
                "w-full cursor-pointer truncate rounded-md py-1 pr-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground",
                entry.depth === 1 && "font-medium text-foreground",
              )}
              key={`${entry.slug}:${entry.startOffset}`}
              onClick={() => scrollHeadingInCanvas(entry, idx)}
              style={{ paddingLeft: `${8 + Math.max(0, entry.depth - 1) * 12}px` }}
              title={entry.text}
              type="button"
            >
              {entry.text}
            </button>
          ))}
        </nav>
      ) : doc.kind === "outline" && sdkCtx?.client ? (
        <OutlineRootNodesList documentId={doc.id} />
      ) : (
        <Empty className="py-6" density="compact">
          <EmptyHeader>
            <EmptyMedia variant="icon"><ListIcon /></EmptyMedia>
            <EmptyDescription>{t("reader.sidebarOutlineEmpty")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </TabsPanel>
  );
}

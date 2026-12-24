import {
  DOCUMENT_KINDS,
  extractToc,
  stripLeadingDuplicateTitle,
  stripMarkdownSpeakerNotes,
  type DocumentRecord,
  type OutlineNode,
  type TocEntry,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeOutlineNodes } from "@inkade/client-runtime";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, TabsPanel, cn } from "@inkade/ui";
import { ListIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";

export type InspectorContainerRef = { readonly current: HTMLElement | null };

export interface InspectorOutlineTabProps {
  readonly doc: DocumentRecord;
  readonly containerRef?: InspectorContainerRef | undefined;
  readonly activeHeadingId?: string | null | undefined;
}

function scrollHeadingInCanvas(
  containerRef: InspectorContainerRef | undefined,
  entry: TocEntry,
  index: number,
): void {
  const canvas = containerRef?.current;
  if (!canvas) return;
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

function scrollOutlineNodeInCanvas(
  containerRef: InspectorContainerRef | undefined,
  nodeId: string,
): void {
  const canvas = containerRef?.current;
  if (!canvas) return;
  const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(nodeId) : nodeId;
  const el = canvas.querySelector<HTMLElement>(`[data-node-id="${escaped}"]`);
  el?.scrollIntoView({ behavior: "smooth", block: "center" });
}

function OutlineRootNodesList({
  documentId,
  containerRef,
}: {
  readonly documentId: DocumentRecord["id"];
  readonly containerRef?: InspectorContainerRef | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const nodesQuery = useInkadeOutlineNodes(documentId);
  const allRootNodes = useMemo<readonly OutlineNode[]>(
    () =>
      (nodesQuery.data ?? []).filter(
        (n) => n.parentNodeId === null && n.contentText.trim().length > 0,
      ),
    [nodesQuery.data],
  );
  const rootNodes = useMemo(() => allRootNodes.slice(0, 60), [allRootNodes]);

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
    <div className="flex flex-col gap-1">
      <nav aria-label={t("reader.sidebarOutlineTitle")} className="flex flex-col gap-0.5">
        {rootNodes.map((node) => (
          <button
            className="w-full cursor-pointer truncate rounded-md px-2 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
            key={node.id}
            onClick={() => scrollOutlineNodeInCanvas(containerRef, node.id)}
            type="button"
          >
            {node.contentText}
          </button>
        ))}
      </nav>
      {allRootNodes.length > rootNodes.length ? (
        <p
          className="px-2 pt-1 text-[11px] tabular-nums text-muted-foreground"
          data-testid="inspector-outline-truncated-hint"
        >
          {t("reader.sidebarOutlineTruncated", {
            shown: rootNodes.length,
            total: allRootNodes.length,
          })}
        </p>
      ) : null}
    </div>
  );
}

export function InspectorOutlineTab({
  doc,
  containerRef,
  activeHeadingId,
}: InspectorOutlineTabProps): React.ReactElement {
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
          {toc.map((entry, idx) => {
            const isActive = Boolean(activeHeadingId && entry.slug === activeHeadingId);
            return (
              <button
                aria-current={isActive ? "location" : undefined}
                className={cn(
                  "w-full cursor-pointer truncate rounded-md py-1 pr-2 text-left text-xs transition-colors",
                  isActive
                    ? "bg-accent/70 font-medium text-primary"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  entry.depth === 1 && !isActive && "font-medium text-foreground",
                )}
                key={`${entry.slug}:${entry.startOffset}`}
                onClick={() => scrollHeadingInCanvas(containerRef, entry, idx)}
                style={{ paddingLeft: `${8 + Math.max(0, entry.depth - 1) * 12}px` }}
                title={entry.text}
                type="button"
              >
                {entry.text}
              </button>
            );
          })}
        </nav>
      ) : doc.kind === DOCUMENT_KINDS.byKey.Outline && sdkCtx?.client ? (
        <OutlineRootNodesList containerRef={containerRef} documentId={doc.id} />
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

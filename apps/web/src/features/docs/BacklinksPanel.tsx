"use client";

import {
  asDocumentId,
  asOutlineNodeId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentKind,
  type DocumentSummary,
  type EntityLinkRecord,
  type OutlineNode,
  type OutlineNodeId,
  type Space,
  type UnlinkedMentionItem,
} from "@inkade/core";
import { DocumentHoverPreviewPopup, InkadeInlineMarkdown } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { useOptionalSyncEngine } from "@inkade/client-runtime";
import {
  Badge,
  cn,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyState,
  EmptyTitle,
  PreviewCard,
  PreviewCardTrigger,
  type SemanticHue,
} from "@inkade/ui";
import { ArrowUpRightIcon, Link2Icon, ListTreeIcon } from "@inkade/ui/icons";
import { QueryClientContext, useQueries, type QueryClient } from "@tanstack/react-query";
import type React from "react";
import { useContext, useEffect, useMemo, useState } from "react";
import { readOutlineNodesReplicaFirst } from "../../lib/replica-read-helpers.ts";
import { getDocumentKindLabels } from "../shell/document-kind-ui-registry.ts";
import { UnlinkedMentionsSection } from "./UnlinkedMentionsSection.tsx";

export type BacklinksPanelSourceDoc = Pick<DocumentSummary, "id" | "title" | "slug" | "kind"> &
  Partial<Pick<DocumentSummary, "spaceId" | "tags" | "excerpt" | "updatedAt">>;

export type BacklinkSourceNodeSummary = Pick<OutlineNode, "id" | "documentId" | "contentText">;

export function resolveBacklinkSourceDocumentId(
  link: EntityLinkRecord,
  nodeMap: ReadonlyMap<OutlineNodeId, BacklinkSourceNodeSummary>,
): DocumentId | null {
  if (link.srcType === CORE_ENTITY_TYPES.byKey.Document) return asDocumentId(link.srcId);
  if (link.srcType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
    return nodeMap.get(asOutlineNodeId(link.srcId))?.documentId ?? null;
  }
  return null;
}

const EMPTY_NODES: readonly BacklinkSourceNodeSummary[] = [];

function isOutlineNodeSummary(val: unknown): val is BacklinkSourceNodeSummary {
  if (typeof val !== "object" || val === null) return false;
  return (
    typeof Reflect.get(val, "id") === "string" &&
    typeof Reflect.get(val, "documentId") === "string" &&
    typeof Reflect.get(val, "contentText") === "string"
  );
}

function indexCachedNodes(
  queryClient: QueryClient,
  explicitSourceNodes: readonly BacklinkSourceNodeSummary[],
  replicaNodes: readonly BacklinkSourceNodeSummary[],
  fetchedLists: readonly (readonly OutlineNode[] | undefined)[],
): ReadonlyMap<OutlineNodeId, BacklinkSourceNodeSummary> {
  const map = new Map<OutlineNodeId, BacklinkSourceNodeSummary>();
  for (const [, data] of queryClient.getQueriesData<unknown>({
    queryKey: inkadeQueryKeys.outlineNodesPrefix(),
  })) {
    if (!Array.isArray(data)) continue;
    for (const item of data) {
      if (isOutlineNodeSummary(item)) map.set(item.id, item);
    }
  }
  for (const [, data] of queryClient.getQueriesData<unknown>({
    queryKey: ["inkade", "daily"],
  })) {
    if (typeof data !== "object" || data === null || !("nodes" in data)) continue;
    const nodes: unknown = data.nodes;
    if (!Array.isArray(nodes)) continue;
    for (const item of nodes) {
      if (isOutlineNodeSummary(item)) map.set(item.id, item);
    }
  }
  for (const node of replicaNodes) map.set(node.id, node);
  for (const list of fetchedLists) {
    if (!list) continue;
    for (const node of list) map.set(node.id, node);
  }
  for (const node of explicitSourceNodes) map.set(node.id, node);
  return map;
}

function useReplicaOutlineSourceNodes(enabled: boolean): readonly BacklinkSourceNodeSummary[] {
  const syncCtx = useOptionalSyncEngine();
  const [replicaNodes, setReplicaNodes] = useState<readonly BacklinkSourceNodeSummary[]>(EMPTY_NODES);

  useEffect(() => {
    const store = syncCtx?.replicaStore;
    if (!store || !enabled) return;
    let active = true;
    void store.listEntities("outline_node").then(
      (records) => {
        if (!active) return;
        const nodes: BacklinkSourceNodeSummary[] = [];
        for (const rec of records) {
          const data = rec.data as Partial<OutlineNode> | undefined;
          if (data?.id && data.documentId && typeof data.contentText === "string") {
            nodes.push({ id: data.id, documentId: data.documentId, contentText: data.contentText });
          }
        }
        setReplicaNodes(nodes);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [enabled, syncCtx?.replicaStore]);

  return replicaNodes;
}

function BacklinksQueryNodeResolver({
  queryClient,
  links,
  sourceDocuments,
  explicitSourceNodes,
  children,
}: {
  readonly queryClient: QueryClient;
  readonly links: readonly EntityLinkRecord[];
  readonly sourceDocuments: readonly BacklinksPanelSourceDoc[];
  readonly explicitSourceNodes: readonly BacklinkSourceNodeSummary[];
  readonly children: (nodeMap: ReadonlyMap<OutlineNodeId, BacklinkSourceNodeSummary>) => React.ReactElement | null;
}): React.ReactElement | null {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();

  const outlineNodeIdsNeeded = useMemo(() => {
    const ids = new Set<OutlineNodeId>();
    for (const link of links) {
      if (link.srcType === CORE_ENTITY_TYPES.byKey.OutlineNode) ids.add(asOutlineNodeId(link.srcId));
      else if (link.anchor?.nodeId) ids.add(link.anchor.nodeId);
    }
    return ids;
  }, [links]);

  const initialBaseMap = useMemo(
    () => indexCachedNodes(queryClient, explicitSourceNodes, EMPTY_NODES, []),
    [explicitSourceNodes, queryClient],
  );
  const needsReplicaOrRemote = useMemo(() => {
    for (const id of outlineNodeIdsNeeded) {
      if (!initialBaseMap.has(id)) return true;
    }
    return false;
  }, [initialBaseMap, outlineNodeIdsNeeded]);

  const replicaNodes = useReplicaOutlineSourceNodes(needsReplicaOrRemote);
  const baseMap = useMemo(
    () => indexCachedNodes(queryClient, explicitSourceNodes, replicaNodes, []),
    [explicitSourceNodes, queryClient, replicaNodes],
  );
  const hasMissingNode = useMemo(() => {
    for (const id of outlineNodeIdsNeeded) {
      if (!baseMap.has(id)) return true;
    }
    return false;
  }, [baseMap, outlineNodeIdsNeeded]);

  const outlineDocIds = useMemo(() => {
    if (!hasMissingNode || !sdkCtx?.client) return [] as DocumentId[];
    return sourceDocuments.filter((d) => d.kind === DOCUMENT_KINDS.byKey.Outline).map((d) => d.id);
  }, [hasMissingNode, sdkCtx?.client, sourceDocuments]);

  const fetchedResults = useQueries(
    {
      queries: outlineDocIds.map((docId) => ({
        queryKey: inkadeQueryKeys.outlineNodes(docId),
        queryFn: () =>
          readOutlineNodesReplicaFirst({
            client: sdkCtx!.client,
            documentId: docId,
            syncCtx,
          }),
        enabled: Boolean(sdkCtx?.client) && hasMissingNode,
        staleTime: 30_000,
      })),
    },
    queryClient,
  );

  const resolvedMap = useMemo(
    () =>
      indexCachedNodes(
        queryClient,
        explicitSourceNodes,
        replicaNodes,
        fetchedResults.map((res) => res.data),
      ),
    [explicitSourceNodes, fetchedResults, queryClient, replicaNodes],
  );

  return children(resolvedMap);
}

/**
 * Resolves `outline_node` records for backlinks across `QueryClient`, local sync replica, and explicit props.
 */
export function useBacklinkSourceNodeMap(
  links: readonly EntityLinkRecord[],
  explicitSourceNodes: readonly BacklinkSourceNodeSummary[] = [],
): ReadonlyMap<OutlineNodeId, BacklinkSourceNodeSummary> {
  const queryClient = useContext(QueryClientContext);

  const outlineLinksNeedReplica = useMemo(
    () => links.some((link) => link.srcType === CORE_ENTITY_TYPES.byKey.OutlineNode || Boolean(link.anchor?.nodeId)),
    [links],
  );
  const replicaNodes = useReplicaOutlineSourceNodes(outlineLinksNeedReplica);

  return useMemo(() => {
    if (queryClient) {
      return indexCachedNodes(queryClient, explicitSourceNodes, replicaNodes, []);
    }
    const map = new Map<OutlineNodeId, BacklinkSourceNodeSummary>();
    for (const node of replicaNodes) map.set(node.id, node);
    for (const node of explicitSourceNodes) map.set(node.id, node);
    return map;
  }, [explicitSourceNodes, queryClient, replicaNodes]);
}

export interface BacklinksPanelProps {
  readonly links: readonly EntityLinkRecord[];
  readonly unlinkedMentions?: readonly UnlinkedMentionItem[] | undefined;
  readonly sourceDocuments?: readonly BacklinksPanelSourceDoc[] | undefined;
  readonly sourceNodes?: readonly Pick<OutlineNode, "id" | "documentId" | "contentText">[] | undefined;
  readonly spaces?: readonly Space[] | undefined;
  readonly variant?: "panel" | "embedded" | undefined;
  readonly onNavigate?: ((sourceDocumentId: DocumentId, sourceNodeId: OutlineNodeId | null) => void) | undefined;
  readonly onLinkMention?: ((mention: UnlinkedMentionItem) => void) | undefined;
  readonly linkingMentionKey?: string | null | undefined;
  readonly resolveTagColor?: ((tag: string) => SemanticHue | (string & {}) | null | undefined) | undefined;
  readonly className?: string | undefined;
}

interface BacklinkGroup {
  readonly groupKey: string;
  readonly sourceDocumentId: DocumentId | null;
  readonly title: string;
  readonly kind: DocumentKind | null;
  readonly doc: BacklinksPanelSourceDoc | null;
  readonly items: EntityLinkRecord[];
}

function BacklinkGroupCard({
  group,
  kindLabels,
  spaceMap,
  nodeMap,
  onNavigate,
  resolveTagColor,
}: {
  readonly group: BacklinkGroup;
  readonly kindLabels: Readonly<Record<DocumentKind, string>>;
  readonly spaceMap: ReadonlyMap<string, Space>;
  readonly nodeMap: ReadonlyMap<OutlineNodeId, BacklinkSourceNodeSummary>;
  readonly onNavigate?: ((sourceDocumentId: DocumentId, sourceNodeId: OutlineNodeId | null) => void) | undefined;
  readonly resolveTagColor?: ((tag: string) => SemanticHue | (string & {}) | null | undefined) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const canNavigateDoc = group.sourceDocumentId !== null && Boolean(onNavigate);
  const triggerBtn = (
    <button
      className={cn(
        "flex min-w-0 items-center gap-2 text-left",
        canNavigateDoc ? "cursor-pointer hover:underline" : "cursor-default",
      )}
      disabled={!group.sourceDocumentId}
      onClick={() => {
        if (group.sourceDocumentId) onNavigate?.(group.sourceDocumentId, null);
      }}
      type="button"
    >
      {group.kind && <Badge size="sm" variant="secondary">{kindLabels[group.kind]}</Badge>}
      <span className="truncate text-sm font-semibold">{group.title}</span>
    </button>
  );
  const matchedSpace = group.doc?.spaceId ? spaceMap.get(group.doc.spaceId) : undefined;

  return (
    <div className="rounded-lg border border-border bg-card p-3 text-card-foreground">
      <div className="flex items-center justify-between gap-2">
        {group.doc ? (
          <PreviewCard>
            <PreviewCardTrigger render={triggerBtn} />
            <DocumentHoverPreviewPopup
              compact
              doc={group.doc}
              onOpenDocument={onNavigate ? (id) => onNavigate(asDocumentId(id), null) : undefined}
              resolveTagColor={resolveTagColor}
              space={matchedSpace}
            />
          </PreviewCard>
        ) : (
          triggerBtn
        )}
        <Badge size="sm" variant="outline">{group.items.length}</Badge>
      </div>
      <div className="mt-2.5 flex flex-col gap-1.5">
        {group.items.map((item) => {
          const sourceNodeId =
            item.anchor?.nodeId ??
            (item.srcType === CORE_ENTITY_TYPES.byKey.OutlineNode ? asOutlineNodeId(item.srcId) : null);
          const sourceNode = sourceNodeId ? nodeMap.get(sourceNodeId) : undefined;
          const targetDocId = group.sourceDocumentId ?? sourceNode?.documentId ?? null;
          const snippet = item.anchor?.contextSnippet || item.anchor?.quote || "";
          const anchorText = item.anchor?.anchorText;
          return (
            <button
              className="group flex w-full cursor-pointer flex-col gap-1 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted/50 disabled:cursor-default disabled:hover:bg-transparent"
              disabled={!targetDocId}
              key={item.id}
              onClick={() => {
                if (targetDocId) onNavigate?.(targetDocId, sourceNodeId);
              }}
              type="button"
            >
              <div className="relative flex w-full items-center gap-2 text-xs">
                <div className="flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground">
                  {sourceNodeId ? <ListTreeIcon className="size-3.5 shrink-0" /> : <Link2Icon className="size-3.5 shrink-0" />}
                  <span className="truncate">{sourceNode?.contentText || (anchorText ? `#${anchorText}` : t("reader.documentMention"))}</span>
                </div>
                {targetDocId ? (
                  <span
                    className="pointer-events-none absolute right-0 top-1/2 inline-flex -translate-y-1/2 items-center rounded-sm bg-gradient-to-l from-muted via-muted/95 to-transparent pl-3 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                    data-slot="backlink-arrow-overlay"
                  >
                    <ArrowUpRightIcon className="size-3.5 text-muted-foreground" />
                  </span>
                ) : null}
              </div>
              {snippet ? (
                <p className="line-clamp-2 text-xs leading-relaxed text-foreground/85">
                  <InkadeInlineMarkdown interactive={false} text={snippet} />
                </p>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function BacklinksPanelBody({
  links,
  unlinkedMentions = [],
  sourceDocuments = [],
  nodeMap,
  spaces = [],
  variant = "panel",
  onNavigate,
  onLinkMention,
  linkingMentionKey,
  resolveTagColor,
  className,
}: BacklinksPanelProps & {
  readonly nodeMap: ReadonlyMap<OutlineNodeId, BacklinkSourceNodeSummary>;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const kindLabels = getDocumentKindLabels(t);
  const docMap = useMemo(() => new Map(sourceDocuments.map((doc) => [doc.id, doc])), [sourceDocuments]);
  const spaceMap = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);

  const grouped = useMemo(() => {
    const groups = new Map<string, BacklinkGroup>();
    for (const link of links) {
      if (link.srcType !== CORE_ENTITY_TYPES.byKey.Document && link.srcType !== CORE_ENTITY_TYPES.byKey.OutlineNode) continue;
      const resolvedDocId = resolveBacklinkSourceDocumentId(link, nodeMap);
      const node = link.srcType === CORE_ENTITY_TYPES.byKey.OutlineNode ? nodeMap.get(asOutlineNodeId(link.srcId)) : undefined;
      const groupKey = resolvedDocId ?? `outline_node:${link.srcId}`;
      const existing = groups.get(groupKey);
      if (existing) { existing.items.push(link); continue; }
      const doc = resolvedDocId ? (docMap.get(resolvedDocId) ?? null) : null;
      const fallbackTitle =
        resolvedDocId ??
        (node?.contentText || (link.anchor?.anchorText ? `#${link.anchor.anchorText}` : link.srcId));
      groups.set(groupKey, {
        groupKey,
        sourceDocumentId: resolvedDocId,
        title: doc ? resolveDocumentDisplayTitle(doc, t("common.untitled")) : fallbackTitle,
        kind: doc?.kind ?? (link.srcType === CORE_ENTITY_TYPES.byKey.OutlineNode ? "outline" : null),
        doc,
        items: [link],
      });
    }
    return [...groups.values()];
  }, [links, docMap, nodeMap, t]);

  if (grouped.length === 0 && unlinkedMentions.length === 0) {
    if (variant === "embedded") return null;
    return (
      <Empty className={cn("py-6", className)} density="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon"><Link2Icon /></EmptyMedia>
          <EmptyTitle>{t("reader.backlinksEmptyTitle")}</EmptyTitle>
          <EmptyDescription>{t("reader.backlinksEmptyDesc")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className={cn("flex flex-col gap-4", className)}>
      {grouped.length === 0 ? (
        variant === "panel" ? (
          <EmptyState
            className="px-3 py-4"
            density="compact"
            description={t("reader.backlinksEmptyTitle")}
            surface="dashed"
          />
        ) : null
      ) : (
        <div className="flex flex-col gap-3">
          {grouped.map((group) => (
            <BacklinkGroupCard group={group} key={group.groupKey} kindLabels={kindLabels} nodeMap={nodeMap} onNavigate={onNavigate} resolveTagColor={resolveTagColor} spaceMap={spaceMap} />
          ))}
        </div>
      )}
      {(variant === "panel" || unlinkedMentions.length > 0) && (
        <UnlinkedMentionsSection docMap={docMap} hasGroupedLinks={grouped.length > 0} linkingMentionKey={linkingMentionKey} onLinkMention={onLinkMention} onNavigate={onNavigate} resolveTagColor={resolveTagColor} spaceMap={spaceMap} unlinkedMentions={unlinkedMentions} />
      )}
    </div>
  );
}

export function BacklinksPanel(props: BacklinksPanelProps): React.ReactElement | null {
  const queryClient = useContext(QueryClientContext);
  const explicitSourceNodes = props.sourceNodes ?? EMPTY_NODES;
  const hasOutlineLinks = props.links.some(
    (link) => link.srcType === CORE_ENTITY_TYPES.byKey.OutlineNode || Boolean(link.anchor?.nodeId),
  );
  const staticNodeMap = useMemo(
    () => new Map(explicitSourceNodes.map((node) => [node.id, node])),
    [explicitSourceNodes],
  );

  if (queryClient && hasOutlineLinks) {
    return (
      <BacklinksQueryNodeResolver
        explicitSourceNodes={explicitSourceNodes}
        links={props.links}
        queryClient={queryClient}
        sourceDocuments={props.sourceDocuments ?? []}
      >
        {(resolvedNodeMap) => <BacklinksPanelBody {...props} nodeMap={resolvedNodeMap} />}
      </BacklinksQueryNodeResolver>
    );
  }

  return <BacklinksPanelBody {...props} nodeMap={staticNodeMap} />;
}

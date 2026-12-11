"use client";

import type {
  ContentTrustTier,
  DocumentId,
  DocumentKind,
  DocumentSummary,
  EntityRef,
  OutlineNodeId,
  SpaceId,
} from "@inkade/core";
import { InkadeRichText } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, cn, GridDisclosure } from "@inkade/ui";
import {
  ChatCodeIcon,
  CheckSquareIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderKanbanIcon,
  ListTreeIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SharedI18nTranslateFn } from "../shared/formatters.ts";

function formatCitationHeading(headingPath: string, t: SharedI18nTranslateFn): string {
  const rawHeading = headingPath.trim();
  const pageMatch = /^Page\s+(\d+)$/i.exec(rawHeading);
  if (pageMatch) {
    return t("agentControl.citationAnchorPage", { page: pageMatch[1] ?? "1" });
  }
  return t("agentControl.citationAnchorSection", { heading: rawHeading });
}

export interface CitedSourceItem {
  readonly id?: string | undefined;
  readonly index?: number | undefined;
  readonly target?: EntityRef | undefined;
  readonly citationKind?: "text" | "record" | undefined;
  readonly fieldKeys?: readonly string[] | undefined;
  readonly hop?: 0 | 1 | undefined;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly documentId?: DocumentId | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly headingPath?: string | null | undefined;
  readonly nodeId?: OutlineNodeId | null | undefined;
  readonly documentTitle: string;
  readonly excerpt: string;
  readonly highlightTerms?: readonly string[] | undefined;
  readonly kind?: DocumentKind | undefined;
}

function renderCitationEntityIcon(target: EntityRef | undefined): React.ReactElement {
  switch (target?.entityType) {
    case "task":
      return <CheckSquareIcon className="size-3.5" />;
    case "project":
      return <FolderKanbanIcon className="size-3.5" />;
    case "outline_node":
      return <ListTreeIcon className="size-3.5" />;
    case "entity_comment":
      return <ChatCodeIcon className="size-3.5" />;
    default:
      return <FileTextIcon className="size-3.5" />;
  }
}

export interface ExcerptHighlightSegment {
  readonly text: string;
  readonly highlighted: boolean;
}

export function splitHighlightedExcerpt(
  excerpt: string,
  terms: readonly string[] = [],
): readonly ExcerptHighlightSegment[] {
  const cleanTerms = terms.map((t) => t.trim()).filter((t) => t.length > 0);
  if (!excerpt || cleanTerms.length === 0) {
    return excerpt ? [{ text: excerpt, highlighted: false }] : [];
  }
  const escaped = cleanTerms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const regex = new RegExp(`(${escaped.join("|")})`, "gi");
  const parts = excerpt.split(regex);
  const lowerSet = new Set(cleanTerms.map((t) => t.toLowerCase()));
  return parts
    .filter((p) => p.length > 0)
    .map((part) => ({ text: part, highlighted: lowerSet.has(part.toLowerCase()) }));
}

export function extractCitationsFromSummary(
  summary: string | null | undefined,
  docs: readonly (Pick<DocumentSummary, "id" | "title" | "slug" | "kind" | "excerpt"> & {
    readonly contentText?: string | undefined;
  })[],
): CitedSourceItem[] {
  if (!summary || !summary.trim()) return [];
  const docByKey = new Map<
    string,
    Pick<DocumentSummary, "id" | "title" | "slug" | "kind" | "excerpt"> & {
      readonly contentText?: string | undefined;
    }
  >();
  for (const doc of docs) {
    docByKey.set(doc.id.toLowerCase(), doc);
    docByKey.set(doc.slug.toLowerCase(), doc);
    docByKey.set(doc.title.trim().toLowerCase(), doc);
  }

  const seenTargets = new Set<string>();
  const citations: CitedSourceItem[] = [];
  const pattern = /\[\[([^[\]|]+)(?:\|([^[\]]+))?\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(summary)) !== null) {
    const rawTarget = (match[1] ?? "").split("#")[0]?.trim() ?? "";
    if (!rawTarget) continue;
    const key = rawTarget.toLowerCase();
    if (seenTargets.has(key)) continue;
    seenTargets.add(key);

    const matchedDoc = docByKey.get(key);
    const contextStart = Math.max(0, match.index - 40);
    const contextEnd = Math.min(summary.length, match.index + match[0].length + 60);
    const fallbackExcerpt = summary.slice(contextStart, contextEnd).replace(/\s+/g, " ").trim();

    citations.push({
      id: matchedDoc?.id ?? `cite-${citations.length + 1}`,
      index: citations.length + 1,
      documentId: matchedDoc?.id,
      documentTitle: matchedDoc?.title ?? rawTarget,
      excerpt: matchedDoc?.excerpt || matchedDoc?.contentText?.slice(0, 180) || fallbackExcerpt,
      highlightTerms: [rawTarget],
      kind: matchedDoc?.kind,
    });
  }

  return citations;
}

function CitedNumberPills({
  citations,
  expandedIndex,
  onToggleIndex,
}: {
  readonly citations: readonly CitedSourceItem[];
  readonly expandedIndex: number | null;
  readonly onToggleIndex: (idx: number) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {citations.map((cite, idx) => {
        const num = cite.index ?? idx + 1;
        const isActive = expandedIndex === idx;
        const citeTitle = cite.documentTitle.trim() || t("common.untitled");
        return (
          <button
            aria-expanded={isActive}
            aria-label={t("agentControl.toggleCitationAria", { index: num, title: citeTitle })}
            className={cn(
              "inline-flex size-5 cursor-pointer items-center justify-center rounded-full border font-mono text-[10px] font-semibold tabular-nums transition-[transform,colors,border-color] duration-[var(--duration-micro)] ease-[var(--ease-out-strong)] active:scale-[0.94]",
              isActive
                ? "border-foreground bg-foreground text-background"
                : "border-border bg-card text-muted-foreground hover:border-foreground/40 hover:text-foreground",
            )}
            data-citation-index={num}
            key={cite.id ?? `${cite.documentTitle}-${idx}`}
            onClick={() => onToggleIndex(idx)}
            type="button"
          >
            {num}
          </button>
        );
      })}
    </div>
  );
}

function CitedSourceExcerptCard({
  citation,
  segments,
  onOpenSource,
}: {
  readonly citation: CitedSourceItem;
  readonly segments: readonly ExcerptHighlightSegment[];
  readonly onOpenSource?: ((citation: CitedSourceItem) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3 shadow-[var(--shadow-card)]"
      data-slot="cited-source-excerpt"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span
            aria-hidden="true"
            className="inline-flex size-[22px] shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"
          >
            {renderCitationEntityIcon(citation.target)}
          </span>
          <span className="truncate text-xs font-semibold text-foreground">
            {citation.documentTitle.trim() || t("common.untitled")}
          </span>
          {citation.citationKind === "record" ? (
            <Badge data-citation-kind="record" size="sm" variant="info">
              {t("ask.citationKindRecord")}
            </Badge>
          ) : null}
          {citation.hop === 1 ? (
            <Badge size="sm" variant="outline">
              {t("ask.citationHopBadge")}
            </Badge>
          ) : null}
          {citation.headingPath &&
          citation.headingPath.trim().toLowerCase() !== citation.documentTitle.trim().toLowerCase() ? (
            <span className="truncate rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              {formatCitationHeading(citation.headingPath, t)}
            </span>
          ) : null}
          {citation.nodeId ? (
            <span className="truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              {t("agentControl.citationAnchorNode", { nodeId: citation.nodeId })}
            </span>
          ) : null}
          {citation.citationKind === "record" && citation.fieldKeys && citation.fieldKeys.length > 0 ? (
            <span className="truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              {citation.fieldKeys.slice(0, 4).join(", ")}
            </span>
          ) : null}
        </div>

        {onOpenSource ? (
          <button
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[11px] font-medium text-muted-foreground transition-colors duration-[var(--duration-micro)] hover:text-foreground"
            onClick={() => onOpenSource(citation)}
            type="button"
          >
            <span>{t("agentControl.openSourceLink")}</span>
            <ExternalLinkIcon aria-hidden="true" className="size-3" />
          </button>
        ) : null}
      </div>

      {segments.length > 0 ? (
        <p className="text-xs leading-relaxed text-muted-foreground">
          {segments.map((seg, idx) =>
            seg.highlighted ? (
              <mark className="rounded-xs bg-warning/18 px-0.5 text-foreground" key={idx}>
                {seg.text}
              </mark>
            ) : (
              <span key={idx}>{seg.text}</span>
            ),
          )}
        </p>
      ) : null}
    </div>
  );
}

export interface CitedAnswerCardProps {
  readonly answer?: string | undefined;
  readonly citations: readonly CitedSourceItem[];
  readonly defaultExpandedIndex?: number | null | undefined;
  readonly streaming?: boolean | undefined;
  readonly onOpenSource?: ((citation: CitedSourceItem) => void) | undefined;
  readonly className?: string | undefined;
}

export function CitedAnswerCard({
  answer,
  citations,
  defaultExpandedIndex = 0,
  streaming = false,
  onOpenSource,
  className,
}: CitedAnswerCardProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [expandedIndex, setExpandedIndex] = useState<number | null>(() =>
    citations.length > 0 && defaultExpandedIndex !== null
      ? Math.max(0, Math.min(citations.length - 1, defaultExpandedIndex))
      : null,
  );
  const lastCitationRef = useRef<CitedSourceItem | null>(null);
  const activeCitation = expandedIndex !== null ? (citations[expandedIndex] ?? null) : null;

  useEffect(() => {
    if (activeCitation) lastCitationRef.current = activeCitation;
    else if (citations.length === 0) lastCitationRef.current = null;
  }, [activeCitation, citations.length]);

  const renderedCitation = activeCitation ?? lastCitationRef.current;
  const segments = useMemo(
    () =>
      renderedCitation
        ? splitHighlightedExcerpt(renderedCitation.excerpt, renderedCitation.highlightTerms)
        : [],
    [renderedCitation],
  );
  const citationIndexByNum = useMemo(() => {
    const map = new Map<number, number>();
    citations.forEach((cite, idx) => map.set(cite.index ?? idx + 1, idx));
    return map;
  }, [citations]);

  const renderInlineCitation = useCallback(
    (num: number): React.ReactNode => {
      const citeIndex = citationIndexByNum.get(num);
      if (citeIndex === undefined) {
        return <span className="mx-0.5 font-mono text-[11px] text-muted-foreground">[{num}]</span>;
      }
      const displayTitle = citations[citeIndex]?.documentTitle.trim() || t("common.untitled");
      return (
        <button
          aria-label={t("agentControl.citationJumpMarkerAria", { index: num, title: displayTitle })}
          className={cn(
            "mx-0.5 inline-flex cursor-pointer items-center rounded px-1 py-0.2 font-mono text-[11px] font-semibold tabular-nums transition-colors duration-[var(--duration-micro)]",
            expandedIndex === citeIndex
              ? "bg-foreground text-background"
              : "bg-muted text-foreground hover:bg-foreground/15",
          )}
          onClick={() => setExpandedIndex(expandedIndex === citeIndex ? null : citeIndex)}
          type="button"
        >
          [{num}]
        </button>
      );
    },
    [citationIndexByNum, citations, expandedIndex, t],
  );

  if (citations.length === 0 && !answer) return null;

  return (
    <div className={cn("flex flex-col gap-2", className)} data-slot="cited-answer-card">
      <div className="flex flex-col gap-2 rounded-xl border border-border/80 bg-card/70 px-3.5 py-3 text-xs leading-relaxed text-foreground/95 shadow-[var(--shadow-card)]">
        {answer ? (
          <InkadeRichText
            className="w-full text-xs leading-relaxed"
            compact
            markdown={answer}
            renderCitation={renderInlineCitation}
            streaming={streaming}
          />
        ) : null}
        {citations.length > 0 ? (
          <CitedNumberPills
            citations={citations}
            expandedIndex={expandedIndex}
            onToggleIndex={(idx) => setExpandedIndex(expandedIndex === idx ? null : idx)}
          />
        ) : null}
      </div>

      {renderedCitation ? (
        <GridDisclosure open={Boolean(activeCitation)}>
          <CitedSourceExcerptCard
            citation={renderedCitation}
            onOpenSource={onOpenSource}
            segments={segments}
          />
        </GridDisclosure>
      ) : null}
    </div>
  );
}

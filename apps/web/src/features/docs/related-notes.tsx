import type { DocumentId, RelatedDocumentHit } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeSearchIndexStatus } from "@inkade/client-runtime";
import { Badge, cn, DocumentKindIcon } from "@inkade/ui";
import { ArrowUpRightIcon, FileTextIcon, Link2Icon, SparklesIcon, TagIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";

/**
 * Why a note shows up next to the one you are reading. The default retrieval path is a local
 * keyword/hash index, so "AI semantic" is only ever claimed when an external embedding provider
 * is actually configured — see `useExternalEmbeddingConfigured`.
 */
export type RelatedNoteReason = "backlink" | "same-tag" | "keyword" | "semantic";

export const RELATED_NOTE_REASON_ORDER: readonly RelatedNoteReason[] = [
  "backlink",
  "same-tag",
  "keyword",
  "semantic",
];

export interface ResolveRelatedNoteReasonInput {
  readonly hit: Pick<RelatedDocumentHit, "documentId" | "tags">;
  readonly activeDocumentId: DocumentId;
  readonly activeTags: readonly string[];
  readonly backlinkDocumentIds: ReadonlySet<DocumentId>;
  readonly semanticEnabled: boolean;
}

function normalizeTags(tags: readonly string[]): readonly string[] {
  return tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean);
}

/** Strongest, most explainable reason wins: an explicit link beats tags, tags beat scoring. */
export function resolveRelatedNoteReason(input: ResolveRelatedNoteReasonInput): RelatedNoteReason {
  if (input.backlinkDocumentIds.has(input.hit.documentId)) return "backlink";
  const activeTags = new Set(normalizeTags(input.activeTags));
  if (normalizeTags(input.hit.tags).some((tag) => activeTags.has(tag))) return "same-tag";
  return input.semanticEnabled ? "semantic" : "keyword";
}

/** True only when an external embedding model is configured; the local hash index is not "AI". */
export function useExternalEmbeddingConfigured(): boolean {
  const statusQuery = useInkadeSearchIndexStatus();
  const provider = statusQuery.data?.provider ?? "local";
  const model = statusQuery.data?.model ?? "";
  return provider !== "local" && !model.includes("local-ngram");
}

/** Honest section title: keyword/link wording unless a real embedding model is live. */
export function useRelatedNotesTitle(): string {
  const { t } = useInkadeTranslation();
  const semanticEnabled = useExternalEmbeddingConfigured();
  return semanticEnabled ? t("inspector.relatedDocsTitleSemantic") : t("inspector.relatedDocsTitle");
}

const REASON_ICONS: Readonly<Record<RelatedNoteReason, React.ReactElement>> = {
  backlink: <Link2Icon className="size-2.5" />,
  "same-tag": <TagIcon className="size-2.5" />,
  keyword: <FileTextIcon className="size-2.5" />,
  semantic: <SparklesIcon className="size-2.5" />,
};

const REASON_LABEL_KEYS = {
  backlink: "inspector.relatedReasonBacklink",
  "same-tag": "inspector.relatedReasonSameTag",
  keyword: "inspector.relatedReasonKeyword",
  semantic: "inspector.relatedReasonSemantic",
} as const satisfies Record<RelatedNoteReason, string>;

const REASON_BADGE_VARIANTS: Readonly<
  Record<RelatedNoteReason, "secondary" | "outline" | "info">
> = {
  backlink: "outline",
  "same-tag": "secondary",
  keyword: "secondary",
  semantic: "info",
};

export function RelatedNoteReasonBadge({
  reason,
}: {
  readonly reason: RelatedNoteReason;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Badge size="sm" variant={REASON_BADGE_VARIANTS[reason]}>
      {REASON_ICONS[reason]}
      <span>{t(REASON_LABEL_KEYS[reason])}</span>
    </Badge>
  );
}

interface RelatedNotesInlineRowProps {
  readonly hit: RelatedDocumentHit;
  readonly reason: RelatedNoteReason;
  readonly onOpen: (documentId: DocumentId) => void;
  readonly testIdPrefix: string;
}

function RelatedNotesInlineRow({
  hit,
  reason,
  onOpen,
  testIdPrefix,
}: RelatedNotesInlineRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <button
      className={cn(
        "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-border/60 bg-card px-2 py-1.5 text-left text-xs transition-colors hover:border-ring/40 hover:bg-accent/40",
      )}
      data-testid={`${testIdPrefix}-${hit.documentId}`}
      onClick={() => onOpen(hit.documentId)}
      type="button"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <DocumentKindIcon className="shrink-0 text-muted-foreground" kind={hit.kind} size="xs" />
        <span className="min-w-0 truncate font-medium text-foreground">
          {hit.title.trim() || t("common.untitled")}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-1.5">
        <RelatedNoteReasonBadge reason={reason} />
        <ArrowUpRightIcon className="size-3 opacity-50" />
      </span>
    </button>
  );
}

export interface RelatedNotesInlineListProps {
  readonly activeDocumentId: DocumentId;
  readonly activeTags: readonly string[];
  readonly backlinkDocumentIds: ReadonlySet<DocumentId>;
  readonly relatedDocs: readonly RelatedDocumentHit[];
  readonly limit?: number | undefined;
  readonly onOpen: (documentId: DocumentId) => void;
  readonly testIdPrefix: string;
}

/**
 * Default-visible, lightweight related list. No disclosure needed: the reason for every row is
 * spelled out, so a reader never has to trust a percentage that the local index cannot justify.
 */
export function RelatedNotesInlineList({
  activeDocumentId,
  activeTags,
  backlinkDocumentIds,
  relatedDocs,
  limit = 3,
  onOpen,
  testIdPrefix,
}: RelatedNotesInlineListProps): React.ReactElement | null {
  const semanticEnabled = useExternalEmbeddingConfigured();
  const rows = useMemo(
    () =>
      relatedDocs.slice(0, limit).map((hit) => ({
        hit,
        reason: resolveRelatedNoteReason({
          hit,
          activeDocumentId,
          activeTags,
          backlinkDocumentIds,
          semanticEnabled,
        }),
      })),
    [activeDocumentId, activeTags, backlinkDocumentIds, limit, relatedDocs, semanticEnabled],
  );
  if (rows.length === 0) return null;
  return (
    <div className="flex flex-col gap-1" data-testid={`${testIdPrefix}-list`}>
      {rows.map((row) => (
        <RelatedNotesInlineRow
          hit={row.hit}
          key={row.hit.documentId}
          onOpen={onOpen}
          reason={row.reason}
          testIdPrefix={testIdPrefix}
        />
      ))}
    </div>
  );
}

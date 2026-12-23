import type { DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  CalendarPlusIcon,
  CloseIcon,
  CornerDownLeftIcon,
  ExternalLinkIcon,
  RefreshIcon,
  SearchIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import {
  Badge,
  Button,
  Card,
  cn,
  CopyButton,
  Input,
  Separator,
  ThinkingIndicator,
} from "@inkade/ui/primitives";
import React, { useState } from "react";
import {
  useSidePanelStore,
  type RelatedHitItem,
  type RelatedScope,
} from "../stores/sidepanel-store.ts";
import { deriveDefaultRelatedQuery } from "./useSidePanelRelatedSearch.ts";

const RELATED_SCOPES: ReadonlyArray<{
  readonly scope: RelatedScope;
  readonly labelKey:
    | "clipper.relatedScopeTitle"
    | "clipper.relatedScopeSelection"
    | "clipper.relatedScopeClips";
}> = [
  { scope: "title", labelKey: "clipper.relatedScopeTitle" },
  { scope: "selection", labelKey: "clipper.relatedScopeSelection" },
  { scope: "clips", labelKey: "clipper.relatedScopeClips" },
];

function renderHighlightedSnippet(snippet: string): React.ReactNode {
  const parts = snippet.split(/(<mark>[\s\S]*?<\/mark>)/gi);
  let offset = 0;
  return parts.map((part) => {
    const key = `${offset}:${part}`;
    offset += part.length;
    const matched = part.match(/^<mark>([\s\S]*)<\/mark>$/i);
    if (matched) {
      return <mark key={key}>{matched[1]}</mark>;
    }
    return <React.Fragment key={key}>{part}</React.Fragment>;
  });
}

const MATCH_SOURCE_LABEL_KEYS: Readonly<
  Record<
    string,
    | "clipper.sidePanelRelatedMatchSemantic"
    | "clipper.sidePanelRelatedMatchHybrid"
    | "clipper.sidePanelRelatedMatchKeyword"
    | "clipper.sidePanelRelatedMatchFilter"
  >
> = {
  semantic: "clipper.sidePanelRelatedMatchSemantic",
  hybrid: "clipper.sidePanelRelatedMatchHybrid",
  keyword: "clipper.sidePanelRelatedMatchKeyword",
  fts: "clipper.sidePanelRelatedMatchKeyword",
  filter: "clipper.sidePanelRelatedMatchFilter",
};

export interface SidePanelRelatedTabProps {
  readonly isConfigured: boolean;
  readonly onSearchSubmit: (query: string) => void;
  readonly onAppendDaily: (hit: RelatedHitItem) => void;
  readonly onCiteInAde: (hit: RelatedHitItem) => void;
  readonly onOpenDoc: (documentId: DocumentId) => void;
}

export function SidePanelRelatedTab({
  isConfigured,
  onSearchSubmit,
  onAppendDaily,
  onCiteInAde,
  onOpenDoc,
}: SidePanelRelatedTabProps) {
  const { t } = useInkadeTranslation();
  const [previewHitId, setPreviewHitId] = useState<string | null>(null);
  const {
    relatedQuery,
    relatedQueryEdited,
    relatedScope,
    relatedLoading,
    relatedError,
    relatedFallbackHint,
    relatedHits,
    spaces,
    selection,
    extracted,
    activeTab,
    patch,
  } = useSidePanelStore();

  const displayQuery = relatedQueryEdited
    ? relatedQuery
    : deriveDefaultRelatedQuery({
        relatedScope,
        selectionQuote: selection?.quote,
        extractedTitle: extracted?.title,
        activeTabTitle: activeTab?.title,
      });

  const resetToArticleRelated = () => {
    setPreviewHitId(null);
    patch({
      relatedQueryEdited: false,
      relatedQuery: "",
      relatedScope: "title",
    });
  };

  const scopeNotice =
    spaces.length > 0
      ? t("clipper.sidePanelRelatedScopeNotice", { count: spaces.length })
      : t("clipper.sidePanelRelatedScopeDefault");

  return (
    <Card className="gap-2.5 rounded-lg px-3 py-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="m-0 text-xs font-semibold text-foreground">
          {t("clipper.sidePanelRelatedTitle")}
        </h2>
        {relatedQueryEdited ? (
          <Button
            className="h-auto px-1 py-0 text-[11px]"
            onClick={resetToArticleRelated}
            size="xs"
            type="button"
            variant="link"
          >
            {t("clipper.sidePanelRelatedBackToArticle")}
          </Button>
        ) : null}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSearchSubmit(displayQuery);
        }}
      >
        <Input
          className="w-full"
          endAddon={
            <div className="flex items-center gap-0.5">
              {displayQuery ? (
                <Button
                  aria-label={t("clipper.sidePanelSearchClearAria")}
                  className="size-5 rounded-full p-0 text-muted-foreground hover:bg-muted-foreground/15 hover:text-foreground sm:size-5"
                  onClick={resetToArticleRelated}
                  size="icon-xs"
                  title={t("clipper.sidePanelRelatedBackToArticle")}
                  type="button"
                  variant="ghost"
                >
                  <CloseIcon className="size-3" />
                </Button>
              ) : null}
              <Button
                aria-label={t("clipper.sidePanelTabRelated")}
                className="size-5 rounded-full p-0 text-muted-foreground hover:bg-muted-foreground/15 hover:text-foreground sm:size-5"
                disabled={relatedLoading || !isConfigured}
                size="icon-xs"
                title={t("clipper.sidePanelTabRelated")}
                type="submit"
                variant="ghost"
              >
                <CornerDownLeftIcon className="size-3" />
              </Button>
            </div>
          }
          id="sp-related-query"
          onChange={(e) => patch({ relatedQueryEdited: true, relatedQuery: e.target.value })}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Escape") {
              e.preventDefault();
              resetToArticleRelated();
            }
          }}
          placeholder={t("clipper.sidePanelRelatedSearchPlaceholder")}
          size="sm"
          startAddon={<SearchIcon className="size-3.5" />}
          type="text"
          value={displayQuery}
        />
      </form>

      <div className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
        <span>{t("clipper.sidePanelSearchFilterHint")}</span>
        <span>{scopeNotice}</span>
      </div>

      <div className="flex flex-wrap items-center gap-1">
        {RELATED_SCOPES.map(({ scope, labelKey }) => {
          const isSelected = relatedScope === scope;
          return (
            <Button
              aria-pressed={isSelected}
              className={cn(
                "h-6 px-2 text-[11px]",
                isSelected
                  ? "border-foreground/30 bg-foreground/8 text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
              disabled={scope === "selection" && !selection?.quote}
              key={scope}
              onClick={() => patch({ relatedQueryEdited: false, relatedScope: scope })}
              size="xs"
              variant="outline"
            >
              <span>{t(labelKey)}</span>
            </Button>
          );
        })}
      </div>

      {relatedFallbackHint ? (
        <span className="text-[11px] text-muted-foreground" role="status">
          {relatedFallbackHint}
        </span>
      ) : null}

      {(() => {
        if (relatedLoading) {
          return <ThinkingIndicator label={t("clipper.sidePanelRelatedLoading")} size="sm" />;
        }
        if (relatedError) {
          return (
            <div className="flex items-center justify-between gap-2 rounded-md border border-destructive-border bg-destructive-subtle px-2.5 py-2 text-xs text-destructive-text">
              <span className="min-w-0 flex-1 break-words">{relatedError}</span>
              <Button
                onClick={() => onSearchSubmit(displayQuery)}
                size="xs"
                type="button"
                variant="outline"
              >
                <RefreshIcon className="size-3" />
                <span>{t("common.retry")}</span>
              </Button>
            </div>
          );
        }
        if (relatedHits.length === 0) {
          return (
            <div className="flex flex-col gap-2 py-1 text-xs text-muted-foreground">
              <span>{t("clipper.sidePanelRelatedEmptyHint")}</span>
              {relatedQueryEdited ? (
                <div>
                  <Button onClick={resetToArticleRelated} size="xs" type="button" variant="outline">
                    {t("clipper.sidePanelRelatedBackToArticle")}
                  </Button>
                </div>
              ) : null}
            </div>
          );
        }
        return relatedHits.map((hit, index) => {
          const isPreviewOpen = previewHitId === hit.documentId;
          const matchKey = hit.matchSource ? MATCH_SOURCE_LABEL_KEYS[hit.matchSource] : undefined;
          const matchBadgeLabel = matchKey ? t(matchKey) : hit.matchSource;
          return (
            <div className="flex flex-col gap-1.5" key={hit.documentId}>
              {index > 0 ? <Separator /> : null}
              <div className="flex items-center justify-between gap-2">
                <button
                  className="min-w-0 flex-1 cursor-pointer truncate border-0 bg-transparent p-0 text-left text-[12.5px] font-semibold text-foreground hover:underline"
                  onClick={() => setPreviewHitId((prev) => (prev === hit.documentId ? null : hit.documentId))}
                  title={hit.title}
                  type="button"
                >
                  {hit.title}
                </button>
                {matchBadgeLabel ? (
                  <Badge className="shrink-0" size="sm" variant="secondary">
                    {matchBadgeLabel}
                  </Badge>
                ) : null}
              </div>
              {hit.snippet ? (
                <p
                  className={cn(
                    "ink-search-snippet m-0 text-xs leading-relaxed text-muted-foreground",
                    isPreviewOpen ? "whitespace-pre-wrap" : "line-clamp-2",
                  )}
                >
                  {renderHighlightedSnippet(hit.snippet)}
                </p>
              ) : null}
              <div className="flex flex-wrap items-center justify-between gap-1 pt-0.5">
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    aria-expanded={isPreviewOpen}
                    onClick={() =>
                      setPreviewHitId((prev) => (prev === hit.documentId ? null : hit.documentId))
                    }
                    size="xs"
                    type="button"
                    variant="outline"
                  >
                    <span>
                      {isPreviewOpen
                        ? t("clipper.sidePanelRelatedHidePreviewBtn")
                        : t("clipper.sidePanelRelatedPreviewBtn")}
                    </span>
                  </Button>
                  <Button
                    onClick={() => onOpenDoc(hit.documentId)}
                    size="xs"
                    type="button"
                    variant="outline"
                  >
                    <ExternalLinkIcon className="size-3" />
                    <span>{t("clipper.openInInkade")}</span>
                  </Button>
                  <CopyButton
                    copiedLabel={t("clipper.sidePanelCopied")}
                    label={t("clipper.sidePanelCopyWikilink")}
                    showLabel
                    size="xs"
                    value={`[[${hit.title}]]`}
                    variant="ghost"
                  />
                  <Button
                    onClick={() => onAppendDaily(hit)}
                    size="xs"
                    type="button"
                    variant="ghost"
                  >
                    <CalendarPlusIcon className="size-3" />
                    <span>{t("clipper.sidePanelAppendDailyBtn")}</span>
                  </Button>
                </div>
                <Button
                  aria-label={t("clipper.sidePanelInsertWikilinkToAde")}
                  data-testid="related-handoff-trigger"
                  onClick={() => onCiteInAde(hit)}
                  size="xs"
                  title={t("clipper.sidePanelInsertWikilinkToAde")}
                  type="button"
                  variant="outline"
                >
                  <SparklesIcon className="size-3" />
                  <span>{t("clipper.sidePanelHandoffBtn")}</span>
                </Button>
              </div>
            </div>
          );
        });
      })()}
    </Card>
  );
}

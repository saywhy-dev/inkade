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
import React from "react";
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
  const {
    relatedQuery,
    relatedQueryEdited,
    relatedScope,
    relatedLoading,
    relatedError,
    relatedHits,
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

  return (
    <Card className="gap-2.5 rounded-lg px-3 py-3">
      <h2 className="m-0 text-xs font-semibold text-foreground">
        {t("clipper.sidePanelRelatedTitle")}
      </h2>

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
                  onClick={() => patch({ relatedQueryEdited: true, relatedQuery: "" })}
                  size="icon-xs"
                  title={t("clipper.sidePanelSearchClearAria")}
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
              patch({ relatedQueryEdited: true, relatedQuery: "" });
            }
          }}
          placeholder={t("clipper.sidePanelRelatedSearchPlaceholder")}
          size="sm"
          startAddon={<SearchIcon className="size-3.5" />}
          type="text"
          value={displayQuery}
        />
      </form>

      <span className="text-[10.5px] text-muted-foreground">
        {t("clipper.sidePanelSearchFilterHint")}
      </span>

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

      {relatedLoading ? (
        <ThinkingIndicator label={t("clipper.sidePanelRelatedLoading")} size="sm" />
      ) : relatedError ? (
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
      ) : relatedHits.length > 0 ? (
        relatedHits.map((hit, index) => (
          <div className="flex flex-col gap-1.5" key={hit.documentId}>
            {index > 0 ? <Separator /> : null}
            <div className="flex items-center justify-between gap-2">
              <strong className="min-w-0 truncate text-[12.5px] font-semibold text-foreground">
                {hit.title}
              </strong>
              {hit.matchSource ? (
                <Badge size="sm" variant="secondary">
                  {hit.matchSource}
                </Badge>
              ) : null}
            </div>
            {hit.snippet ? (
              <p className="ink-search-snippet m-0 text-xs leading-relaxed text-muted-foreground">
                {renderHighlightedSnippet(hit.snippet)}
              </p>
            ) : null}
            <div className="flex items-center justify-between gap-1.5 pt-0.5">
              <Button onClick={() => onCiteInAde(hit)} size="xs" variant="outline">
                <SparklesIcon className="size-3" />
                <span>{t("clipper.sidePanelInsertWikilinkToAde")}</span>
              </Button>
              <div className="flex items-center gap-1">
                <CopyButton
                  copiedLabel={t("clipper.sidePanelCopied")}
                  label={t("clipper.sidePanelCopyWikilink")}
                  size="xs"
                  value={`[[${hit.title}]]`}
                  variant="ghost"
                />
                <Button
                  aria-label={t("clipper.sidePanelAppendDailyBtn")}
                  onClick={() => onAppendDaily(hit)}
                  size="icon-xs"
                  title={t("clipper.sidePanelAppendDailyBtn")}
                  variant="ghost"
                >
                  <CalendarPlusIcon className="size-3.5" />
                </Button>
                <Button
                  aria-label={t("clipper.openInInkade")}
                  onClick={() => onOpenDoc(hit.documentId)}
                  size="icon-xs"
                  title={t("clipper.openInInkade")}
                  variant="ghost"
                >
                  <ExternalLinkIcon className="size-3.5" />
                </Button>
              </div>
            </div>
          </div>
        ))
      ) : (
        <span className="text-xs text-muted-foreground">{t("clipper.sidePanelRelatedEmpty")}</span>
      )}
    </Card>
  );
}

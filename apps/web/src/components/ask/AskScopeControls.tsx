import type {
  AskContextMode,
  AskSynthesisDepth,
  DocumentId,
  DocumentSummary,
  HighlightId,
  SavedView,
  SemanticSearchMode,
  Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  cn,
  Input,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Switch,
} from "@inkade/ui";
import { CloseIcon } from "@solar-icons/react/linear/close";
import type React from "react";

export interface AskScopeFilterState {
  readonly contextMode: AskContextMode;
  readonly selectedSpaceId: string;
  readonly selectedViewId: string;
  readonly selectedTag: string;
  readonly docSearchQuery: string;
  readonly selectedDocIds: readonly DocumentId[];
  readonly highlightIds: readonly HighlightId[];
  readonly searchMode: SemanticSearchMode;
  readonly strictGrounded: boolean;
  readonly depth: AskSynthesisDepth;
}

export const INITIAL_ASK_SCOPE_STATE: AskScopeFilterState = {
  contextMode: "all",
  selectedSpaceId: "",
  selectedViewId: "",
  selectedTag: "",
  docSearchQuery: "",
  selectedDocIds: [],
  highlightIds: [],
  searchMode: "hybrid",
  strictGrounded: false,
  depth: "concise",
};

function AskModeSelectRow({
  scope,
  onPatchScope,
}: {
  readonly scope: AskScopeFilterState;
  readonly onPatchScope: (patch: Partial<AskScopeFilterState>) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const contextLabel =
    scope.contextMode === "space"
      ? t("ask.modeSpace")
      : scope.contextMode === "tag"
        ? t("ask.modeTag")
        : scope.contextMode === "savedView"
          ? t("ask.modeSavedView")
          : scope.contextMode === "documents"
            ? t("ask.modeDocuments")
            : t("ask.modeAll");
  const searchLabel =
    scope.searchMode === "semantic" ? t("ask.searchSemantic") : scope.searchMode === "keyword" ? t("ask.searchKeyword") : t("ask.searchHybrid");

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="flex items-center gap-2">
        <span className="shrink-0 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{t("ask.contextModeLabel")}</span>
        <div className="w-40">
          <Select
            onValueChange={(val) => {
              if (val === "all" || val === "space" || val === "tag" || val === "savedView" || val === "documents") {
                onPatchScope({
                  contextMode: val,
                  ...(val === "documents" ? { strictGrounded: true } : {}),
                });
              }
            }}
            value={scope.contextMode}
          >
            <SelectTrigger aria-label={t("ask.contextModeLabel")} size="sm"><SelectValue>{contextLabel}</SelectValue></SelectTrigger>
            <SelectPopup>
              <SelectItem value="all">{t("ask.modeAll")}</SelectItem>
              <SelectItem value="space">{t("ask.modeSpace")}</SelectItem>
              <SelectItem value="tag">{t("ask.modeTag")}</SelectItem>
              <SelectItem value="savedView">{t("ask.modeSavedView")}</SelectItem>
              <SelectItem value="documents">{t("ask.modeDocuments")}</SelectItem>
            </SelectPopup>
          </Select>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <span className="shrink-0 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{t("ask.searchModeLabel")}</span>
        <div className="w-36">
          <Select
            onValueChange={(val) => {
              if (val === "hybrid" || val === "semantic" || val === "keyword") onPatchScope({ searchMode: val });
            }}
            value={scope.searchMode}
          >
            <SelectTrigger aria-label={t("ask.searchModeLabel")} size="sm"><SelectValue>{searchLabel}</SelectValue></SelectTrigger>
            <SelectPopup>
              <SelectItem value="hybrid">{t("ask.searchHybrid")}</SelectItem>
              <SelectItem value="semantic">{t("ask.searchSemantic")}</SelectItem>
              <SelectItem value="keyword">{t("ask.searchKeyword")}</SelectItem>
            </SelectPopup>
          </Select>
        </div>
      </div>
    </div>
  );
}

export function AskScopeControls({
  scope,
  spaces,
  savedViews,
  filteredPickDocs,
  onPatchScope,
  onToggleDoc,
}: {
  readonly scope: AskScopeFilterState;
  readonly spaces: readonly Space[];
  readonly savedViews: readonly SavedView[];
  readonly filteredPickDocs: readonly DocumentSummary[];
  readonly onPatchScope: (patch: Partial<AskScopeFilterState>) => void;
  readonly onToggleDoc: (docId: DocumentId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex flex-col gap-2.5 rounded-xl border bg-card/60 p-3">
      <AskModeSelectRow onPatchScope={onPatchScope} scope={scope} />

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-border/50 pt-2">
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
          <Switch
            aria-label={t("ask.strictGroundedLabel")}
            checked={scope.strictGrounded}
            data-testid="ask-strict-grounded-switch"
            onCheckedChange={(checked) => onPatchScope({ strictGrounded: checked })}
          />
          <span className="font-medium">{t("ask.strictGroundedLabel")}</span>
        </label>

        <div className="flex items-center gap-2">
          <span className="text-[11px] font-medium text-muted-foreground">
            {t("ask.depthLabel")}
          </span>
          <SegmentedControl data-testid="ask-depth-control" size="sm">
            <SegmentedControlItem
              onClick={() => onPatchScope({ depth: "concise" })}
              pressed={scope.depth === "concise"}
            >
              {t("ask.depthConcise")}
            </SegmentedControlItem>
            <SegmentedControlItem
              onClick={() => onPatchScope({ depth: "detailed" })}
              pressed={scope.depth === "detailed"}
            >
              {t("ask.depthDetailed")}
            </SegmentedControlItem>
          </SegmentedControl>
        </div>
      </div>

      {scope.highlightIds.length > 0 ? (
        <div className="flex items-center gap-1.5" data-testid="ask-highlight-scope-badge">
          <Badge className="gap-1" size="sm" variant="info">
            <span>{t("ask.lockedHighlightsCount", { count: scope.highlightIds.length })}</span>
            <button
              aria-label={t("ask.clearHighlightScopeAria")}
              className="inline-flex cursor-pointer items-center text-current/80 hover:text-current"
              onClick={() => onPatchScope({ highlightIds: [] })}
              type="button"
            >
              <CloseIcon className="size-2.5" />
            </button>
          </Badge>
        </div>
      ) : null}

      {scope.contextMode === "space" ? (
        <Select onValueChange={(v) => onPatchScope({ selectedSpaceId: v ?? "" })} value={scope.selectedSpaceId}>
          <SelectTrigger aria-label={t("ask.pickSpacePlaceholder")} size="sm"><SelectValue placeholder={t("ask.pickSpacePlaceholder")} /></SelectTrigger>
          <SelectPopup>{spaces.map((space) => <SelectItem key={space.id} value={space.id}>{space.name}</SelectItem>)}</SelectPopup>
        </Select>
      ) : null}

      {scope.contextMode === "savedView" ? (
        <Select onValueChange={(v) => onPatchScope({ selectedViewId: v ?? "" })} value={scope.selectedViewId}>
          <SelectTrigger aria-label={t("ask.pickSavedViewPlaceholder")} size="sm"><SelectValue placeholder={t("ask.pickSavedViewPlaceholder")} /></SelectTrigger>
          <SelectPopup>{savedViews.map((view) => <SelectItem key={view.id} value={view.id}>{view.name}</SelectItem>)}</SelectPopup>
        </Select>
      ) : null}

      {scope.contextMode === "tag" ? (
        <Input aria-label={t("ask.modeTag")} onChange={(e) => onPatchScope({ selectedTag: e.target.value })} placeholder={t("ask.tagPlaceholder")} size="sm" value={scope.selectedTag} />
      ) : null}

      {scope.contextMode === "documents" ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <Input aria-label={t("ask.pickDocsPlaceholder")} className="flex-1" onChange={(e) => onPatchScope({ docSearchQuery: e.target.value })} placeholder={t("ask.pickDocsPlaceholder")} size="sm" value={scope.docSearchQuery} />
            <Badge size="sm" variant="secondary">{t("ask.selectedDocsCount", { count: scope.selectedDocIds.length })}</Badge>
          </div>
          <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto pt-0.5">
            {filteredPickDocs.map((doc) => {
              const picked = scope.selectedDocIds.includes(doc.id);
              return (
                <button
                  className={cn("inline-flex max-w-48 cursor-pointer items-center truncate rounded-md border px-2 py-0.5 text-xs transition-colors duration-[var(--duration-micro)]", picked ? "border-foreground bg-foreground text-background" : "border-border bg-background text-foreground hover:bg-muted")}
                  key={doc.id}
                  onClick={() => onToggleDoc(doc.id)}
                  type="button"
                >
                  <span className="truncate">{doc.title}</span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}

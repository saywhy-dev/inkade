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
import { CloseIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import type { OptionDescriptor } from "../shell/domain-labels.ts";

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
  const contextOptions = useMemo<readonly OptionDescriptor<AskContextMode>[]>(
    () => [
      { value: "all", label: t("ask.modeAll") },
      { value: "space", label: t("ask.modeSpace") },
      { value: "tag", label: t("ask.modeTag") },
      { value: "savedView", label: t("ask.modeSavedView") },
      { value: "documents", label: t("ask.modeDocuments") },
    ],
    [t],
  );
  const searchModeOptions = useMemo<readonly OptionDescriptor<SemanticSearchMode>[]>(
    () => [
      { value: "hybrid", label: t("ask.searchHybrid") },
      { value: "semantic", label: t("ask.searchSemantic") },
      { value: "keyword", label: t("ask.searchKeyword") },
    ],
    [t],
  );
  const contextLabelMap = useMemo(
    () => Object.fromEntries(contextOptions.map((o) => [o.value, o.label])) as Readonly<Record<AskContextMode, string>>,
    [contextOptions],
  );
  const searchLabelMap = useMemo(
    () => Object.fromEntries(searchModeOptions.map((o) => [o.value, o.label])) as Readonly<Record<SemanticSearchMode, string>>,
    [searchModeOptions],
  );

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="flex items-center gap-2">
        <span className="shrink-0 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
          {t("ask.contextModeLabel")}
        </span>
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
            <SelectTrigger aria-label={t("ask.contextModeLabel")} size="sm">
              <SelectValue>{contextLabelMap[scope.contextMode]}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {contextOptions.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <span className="shrink-0 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
          {t("ask.searchModeLabel")}
        </span>
        <div className="w-36">
          <Select
            onValueChange={(val) => {
              if (val === "hybrid" || val === "semantic" || val === "keyword") {
                onPatchScope({ searchMode: val });
              }
            }}
            value={scope.searchMode}
          >
            <SelectTrigger aria-label={t("ask.searchModeLabel")} size="sm">
              <SelectValue>{searchLabelMap[scope.searchMode]}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {searchModeOptions.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      </div>
    </div>
  );
}

function AskDocumentPicker({
  docSearchQuery,
  selectedDocIds,
  filteredPickDocs,
  onPatchScope,
  onToggleDoc,
}: {
  readonly docSearchQuery: string;
  readonly selectedDocIds: readonly DocumentId[];
  readonly filteredPickDocs: readonly DocumentSummary[];
  readonly onPatchScope: (patch: Partial<AskScopeFilterState>) => void;
  readonly onToggleDoc: (docId: DocumentId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <Input
          aria-label={t("ask.pickDocsPlaceholder")}
          className="flex-1"
          onChange={(e) => onPatchScope({ docSearchQuery: e.target.value })}
          placeholder={t("ask.pickDocsPlaceholder")}
          size="sm"
          value={docSearchQuery}
        />
        <Badge size="sm" variant="secondary">
          {t("ask.selectedDocsCount", { count: selectedDocIds.length })}
        </Badge>
      </div>
      <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto pt-0.5">
        {filteredPickDocs.map((doc) => {
          const picked = selectedDocIds.includes(doc.id);
          return (
            <button
              aria-pressed={picked}
              className={cn(
                "inline-flex max-w-48 cursor-pointer items-center truncate rounded-md border px-2 py-0.5 text-xs transition-colors duration-[var(--duration-micro)]",
                picked
                  ? "border-foreground bg-foreground text-background"
                  : "border-border bg-background text-foreground hover:bg-muted",
              )}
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
          <span className="text-[11px] font-medium text-muted-foreground">{t("ask.depthLabel")}</span>
          <SegmentedControl data-testid="ask-depth-control" size="sm">
            <SegmentedControlItem onClick={() => onPatchScope({ depth: "concise" })} pressed={scope.depth === "concise"}>
              {t("ask.depthConcise")}
            </SegmentedControlItem>
            <SegmentedControlItem onClick={() => onPatchScope({ depth: "detailed" })} pressed={scope.depth === "detailed"}>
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
          <SelectTrigger aria-label={t("ask.pickSpacePlaceholder")} size="sm">
            <SelectValue placeholder={t("ask.pickSpacePlaceholder")} />
          </SelectTrigger>
          <SelectPopup>
            {spaces.map((space) => <SelectItem key={space.id} value={space.id}>{space.name}</SelectItem>)}
          </SelectPopup>
        </Select>
      ) : null}

      {scope.contextMode === "savedView" ? (
        <Select onValueChange={(v) => onPatchScope({ selectedViewId: v ?? "" })} value={scope.selectedViewId}>
          <SelectTrigger aria-label={t("ask.pickSavedViewPlaceholder")} size="sm">
            <SelectValue placeholder={t("ask.pickSavedViewPlaceholder")} />
          </SelectTrigger>
          <SelectPopup>
            {savedViews.map((view) => <SelectItem key={view.id} value={view.id}>{view.name}</SelectItem>)}
          </SelectPopup>
        </Select>
      ) : null}

      {scope.contextMode === "tag" ? (
        <Input
          aria-label={t("ask.modeTag")}
          onChange={(e) => onPatchScope({ selectedTag: e.target.value })}
          placeholder={t("ask.tagPlaceholder")}
          size="sm"
          value={scope.selectedTag}
        />
      ) : null}

      {scope.contextMode === "documents" ? (
        <AskDocumentPicker
          docSearchQuery={scope.docSearchQuery}
          filteredPickDocs={filteredPickDocs}
          onPatchScope={onPatchScope}
          onToggleDoc={onToggleDoc}
          selectedDocIds={scope.selectedDocIds}
        />
      ) : null}
    </div>
  );
}

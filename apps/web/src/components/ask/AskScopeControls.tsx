import type {
  AskContextMode,
  AskSynthesisDepth,
  DocumentId,
  DocumentSummary,
  EntityCommentId,
  ProjectId,
  ProjectRecord,
  SavedView,
  SemanticSearchMode,
  Space,
  TaskId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Switch,
} from "@inkade/ui";
import type React from "react";
import { useMemo } from "react";
import type { OptionDescriptor } from "../shell/domain-labels.ts";
import {
  AskContextModeTargetPicker,
  AskLockedEntitiesBar,
} from "./AskScopeTargetControls.tsx";

export interface AskScopeFilterState {
  readonly contextMode: AskContextMode;
  readonly selectedSpaceId: string;
  readonly selectedProjectId: string;
  readonly selectedViewId: string;
  readonly selectedTag: string;
  readonly docSearchQuery: string;
  readonly selectedDocIds: readonly DocumentId[];
  readonly selectedTaskIds: readonly TaskId[];
  readonly selectedProjectIds: readonly ProjectId[];
  readonly commentIds: readonly EntityCommentId[];
  readonly searchMode: SemanticSearchMode;
  readonly strictGrounded: boolean;
  readonly depth: AskSynthesisDepth;
}

export const INITIAL_ASK_SCOPE_STATE: AskScopeFilterState = {
  contextMode: "all",
  selectedSpaceId: "",
  selectedProjectId: "",
  selectedViewId: "",
  selectedTag: "",
  docSearchQuery: "",
  selectedDocIds: [],
  selectedTaskIds: [],
  selectedProjectIds: [],
  commentIds: [],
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
      { value: "project", label: t("ask.modeProject") },
      { value: "tag", label: t("ask.modeTag") },
      { value: "savedView", label: t("ask.modeSavedView") },
      { value: "entities", label: t("ask.modeEntities") },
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
              if (
                val === "all" ||
                val === "space" ||
                val === "project" ||
                val === "tag" ||
                val === "savedView" ||
                val === "entities"
              ) {
                onPatchScope({
                  contextMode: val,
                  ...(val === "entities" ? { strictGrounded: true } : {}),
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

export function AskScopeControls({
  scope,
  spaces,
  projects = [],
  savedViews,
  filteredPickDocs,
  onPatchScope,
  onToggleDoc,
}: {
  readonly scope: AskScopeFilterState;
  readonly spaces: readonly Space[];
  readonly projects?: readonly ProjectRecord[] | undefined;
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

      <AskLockedEntitiesBar
        commentIds={scope.commentIds}
        onClearComments={() => onPatchScope({ commentIds: [] })}
        onClearProjects={() => onPatchScope({ selectedProjectIds: [] })}
        onClearTasks={() => onPatchScope({ selectedTaskIds: [] })}
        selectedProjectIds={scope.selectedProjectIds}
        selectedTaskIds={scope.selectedTaskIds}
      />

      <AskContextModeTargetPicker
        contextMode={scope.contextMode}
        docSearchQuery={scope.docSearchQuery}
        filteredPickDocs={filteredPickDocs}
        onChangeDocSearch={(docSearchQuery) => onPatchScope({ docSearchQuery })}
        onChangeTag={(selectedTag) => onPatchScope({ selectedTag })}
        onSelectProject={(selectedProjectId) => onPatchScope({ selectedProjectId })}
        onSelectSpace={(selectedSpaceId) => onPatchScope({ selectedSpaceId })}
        onSelectView={(selectedViewId) => onPatchScope({ selectedViewId })}
        onToggleDoc={onToggleDoc}
        projects={projects}
        savedViews={savedViews}
        selectedDocIds={scope.selectedDocIds}
        selectedProjectId={scope.selectedProjectId}
        selectedSpaceId={scope.selectedSpaceId}
        selectedTag={scope.selectedTag}
        selectedViewId={scope.selectedViewId}
        spaces={spaces}
      />
    </div>
  );
}

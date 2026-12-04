import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Checkbox,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Switch,
} from "@inkade/ui";
import type React from "react";
import type { BriefingDraftState, useBriefingJobs } from "./useBriefingJobs.ts";

export function BriefingSourcesSection({
  draft,
  setDraft,
  activeSpaces,
  contextPacks,
}: {
  readonly draft: BriefingDraftState;
  readonly setDraft: React.Dispatch<React.SetStateAction<BriefingDraftState>>;
  readonly activeSpaces: readonly Space[];
  readonly contextPacks: ReturnType<typeof useBriefingJobs>["contextPacks"];
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/20 p-3 text-xs">
      <span className="font-medium text-foreground">{t("briefings.fieldSourcesTitle")}</span>
      <div className="flex flex-wrap items-center gap-4">
        <label className="flex items-center gap-2">
          <Switch
            checked={draft.includeRssFeeds}
            onCheckedChange={(checked) => setDraft((prev) => ({ ...prev, includeRssFeeds: Boolean(checked) }))}
          />
          <span>{t("briefings.fieldIncludeRss")}</span>
        </label>
        <label className="flex items-center gap-2">
          <Switch
            checked={draft.includeTasks}
            onCheckedChange={(checked) => setDraft((prev) => ({ ...prev, includeTasks: Boolean(checked) }))}
          />
          <span>{t("briefings.fieldIncludeTasks")}</span>
        </label>
        <label className="flex items-center gap-1.5">
          <span className="text-muted-foreground">{t("briefings.fieldIncludeClipsDays")}</span>
          <Input
            className="w-16"
            max={365}
            min={0}
            onChange={(e) => setDraft((prev) => ({ ...prev, includeClipsLastDays: e.target.value }))}
            size="sm"
            type="number"
            value={draft.includeClipsLastDays}
          />
        </label>
      </div>

      <label className="flex items-center gap-2 pt-1">
        <Checkbox
          checked={draft.sourceAllSpaces}
          onCheckedChange={(checked) => setDraft((prev) => ({ ...prev, sourceAllSpaces: Boolean(checked) }))}
        />
        <span>{t("briefings.fieldSourceSpacesAll")}</span>
      </label>

      {!draft.sourceAllSpaces ? (
        <div className="flex flex-wrap gap-2 pl-5">
          {activeSpaces.map((space) => (
            <label className="flex items-center gap-1.5 text-[11px]" key={space.id}>
              <Checkbox
                checked={draft.sourceSpaceIds.includes(space.id)}
                onCheckedChange={(next) =>
                  setDraft((prev) => ({
                    ...prev,
                    sourceSpaceIds: next
                      ? [...prev.sourceSpaceIds, space.id]
                      : prev.sourceSpaceIds.filter((id) => id !== space.id),
                  }))
                }
              />
              <span>{space.name}</span>
            </label>
          ))}
        </div>
      ) : null}

      {contextPacks.length > 0 ? (
        <div className="flex flex-col gap-1 pt-1">
          <span className="text-[11px] text-muted-foreground">{t("briefings.fieldContextPacks")}</span>
          <div className="flex flex-wrap gap-2">
            {contextPacks.map((pack) => (
              <label className="flex items-center gap-1.5 text-[11px]" key={pack.id}>
                <Checkbox
                  checked={draft.contextPackIds.includes(pack.id)}
                  onCheckedChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      contextPackIds: next
                        ? [...prev.contextPackIds, pack.id]
                        : prev.contextPackIds.filter((id) => id !== pack.id),
                    }))
                  }
                />
                <span>{pack.name}</span>
              </label>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function BriefingTargetSection({
  draft,
  setDraft,
  activeSpaces,
  defaultArticleSpaceId,
  selectedTargetSpaceLabel,
}: {
  readonly draft: BriefingDraftState;
  readonly setDraft: React.Dispatch<React.SetStateAction<BriefingDraftState>>;
  readonly activeSpaces: readonly Space[];
  readonly defaultArticleSpaceId: SpaceId | null;
  readonly selectedTargetSpaceLabel: string;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/20 p-3 text-xs">
      <span className="font-medium text-foreground">{t("briefings.fieldTargetMode")}</span>
      <div className="flex flex-wrap gap-1.5">
        <Button
          onClick={() => setDraft((prev) => ({ ...prev, targetMode: "daily_section" }))}
          size="xs"
          type="button"
          variant={draft.targetMode === "daily_section" ? "default" : "outline"}
        >
          {t("briefings.modeDailySection")}
        </Button>
        <Button
          onClick={() => setDraft((prev) => ({ ...prev, targetMode: "space_article" }))}
          size="xs"
          type="button"
          variant={draft.targetMode === "space_article" ? "default" : "outline"}
        >
          {t("briefings.modeSpaceArticle")}
        </Button>
      </div>

      {draft.targetMode === "daily_section" ? (
        <label className="flex flex-col gap-1">
          <span className="text-muted-foreground">{t("briefings.fieldSectionHeading")}</span>
          <Input
            onChange={(e) => setDraft((prev) => ({ ...prev, sectionHeading: e.target.value }))}
            placeholder={t("briefings.fieldSectionHeadingPlaceholder")}
            size="sm"
            value={draft.sectionHeading}
          />
        </label>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <span className="text-muted-foreground">{t("briefings.fieldTargetSpace")}</span>
            <Select
              onValueChange={(value) =>
                setDraft((prev) => ({ ...prev, targetSpaceId: value ? (value as SpaceId) : null }))
              }
              value={draft.targetSpaceId ?? defaultArticleSpaceId ?? ""}
            >
              <SelectTrigger size="sm">
                <SelectValue>{selectedTargetSpaceLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {activeSpaces.map((space) => (
                  <SelectItem key={space.id} value={space.id}>{space.name}</SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">{t("briefings.fieldTitleTemplate")}</span>
            <Input
              onChange={(e) => setDraft((prev) => ({ ...prev, titleTemplate: e.target.value }))}
              placeholder={t("briefings.fieldTitleTemplatePlaceholder")}
              size="sm"
              value={draft.titleTemplate}
            />
          </label>
          <label className="flex flex-col gap-1 sm:col-span-2">
            <span className="text-muted-foreground">{t("briefings.fieldTags")}</span>
            <Input
              onChange={(e) => setDraft((prev) => ({ ...prev, tagsText: e.target.value }))}
              placeholder={t("briefings.fieldTagsPlaceholder")}
              size="sm"
              value={draft.tagsText}
            />
          </label>
        </div>
      )}

      <label className="flex items-center gap-2 pt-1">
        <Switch
          checked={draft.enabled}
          onCheckedChange={(checked) => setDraft((prev) => ({ ...prev, enabled: Boolean(checked) }))}
        />
        <span>{t("briefings.fieldEnabled")}</span>
      </label>
    </div>
  );
}

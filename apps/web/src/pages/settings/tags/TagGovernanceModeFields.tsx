import { useInkadeTranslation } from "@inkade/i18n";
import {
  Input,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  cn,
} from "@inkade/ui";
import { PencilIcon, TableCellsMergeIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { normalizeTag, type TagGovernanceMode, type TagRewriteInput } from "./tag-rewrite.ts";

type Translate = ReturnType<typeof useInkadeTranslation>["t"];

export function resolveTagGovernanceConfirmCopy(
  t: Translate,
  input: TagRewriteInput,
): { readonly title: string; readonly description: string; readonly action: string } {
  if (input.mode === "clear") {
    return {
      title: t("settings.tagsClearConfirmTitle", { tag: input.sourceTag }),
      description: t("settings.tagsClearConfirmDesc", { tag: input.sourceTag }),
      action: t("settings.tagsClearAction"),
    };
  }
  return {
    title: t("settings.tagsRewriteConfirmTitle", { tag: input.sourceTag }),
    description: t("settings.tagsRewriteConfirmDesc", {
      from: input.sourceTag,
      to: normalizeTag(input.nextTag ?? ""),
    }),
    action: t("settings.tagsRewriteAction"),
  };
}

export function TagGovernanceModeFields({
  mode,
  onModeChange,
  sourceTag,
  renameDraft,
  onRenameDraftChange,
  mergeTarget,
  onMergeTargetChange,
  mergeOptions,
}: {
  readonly mode: TagGovernanceMode;
  readonly onModeChange: (next: TagGovernanceMode) => void;
  readonly sourceTag: string;
  readonly renameDraft: string;
  readonly onRenameDraftChange: (next: string) => void;
  readonly mergeTarget: string;
  readonly onMergeTargetChange: (next: string) => void;
  readonly mergeOptions: readonly string[];
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      <SegmentedControl size="sm">
        <SegmentedControlItem
          data-tag-governance-mode="rename"
          onClick={() => onModeChange("rename")}
          pressed={mode === "rename"}
        >
          {t("settings.tagsModeRename")}
        </SegmentedControlItem>
        <SegmentedControlItem
          data-tag-governance-mode="merge"
          onClick={() => onModeChange("merge")}
          pressed={mode === "merge"}
        >
          {t("settings.tagsModeMerge")}
        </SegmentedControlItem>
        <SegmentedControlItem
          data-tag-governance-mode="clear"
          onClick={() => onModeChange("clear")}
          pressed={mode === "clear"}
        >
          {t("settings.tagsModeClear")}
        </SegmentedControlItem>
      </SegmentedControl>

      {mode === "rename" ? (
        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted-foreground">
            {t("settings.tagsRenameFieldLabel")}
          </span>
          <Input
            aria-label={t("settings.tagsRenameFieldLabel")}
            onChange={(event) => onRenameDraftChange(event.target.value)}
            size="sm"
            value={renameDraft}
          />
        </label>
      ) : null}

      {mode === "merge" ? (
        <Select onValueChange={(value) => onMergeTargetChange(value ?? "")} value={mergeTarget}>
          <SelectTrigger aria-label={t("settings.tagsMergeTargetLabel")} className="w-full" size="sm">
            <SelectValue>{mergeTarget || t("settings.tagsMergeTargetPlaceholder")}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {mergeOptions.map((tag) => (
              <SelectItem key={tag} value={tag}>
                {tag}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}

      {mode === "clear" ? (
        <p className={cn("rounded-lg border border-warning-border bg-warning-subtle px-3 py-2 text-xs text-warning-text")}>
          {t("settings.tagsClearHint", { tag: sourceTag })}
        </p>
      ) : null}
    </>
  );
}

export function TagGovernanceHints(): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <ul className="flex flex-col gap-1 rounded-lg border border-border/70 bg-muted/20 p-2.5 text-[11px] text-muted-foreground">
      <li className="inline-flex items-center gap-1.5">
        <PencilIcon className="size-3" />
        {t("settings.tagsGovernanceRowsHint")}
      </li>
      <li className="inline-flex items-center gap-1.5">
        <TableCellsMergeIcon className="size-3" />
        {t("settings.tagsGovernanceMergeHint")}
      </li>
      <li className="inline-flex items-center gap-1.5">
        <TrashIcon className="size-3" />
        {t("settings.tagsGovernanceClearHint")}
      </li>
    </ul>
  );
}

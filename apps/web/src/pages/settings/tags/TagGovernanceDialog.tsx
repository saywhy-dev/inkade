import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeMutation } from "@inkade/sdk/react";
import {
  Button,
  ConfirmActionDialog,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Input,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  TagPill,
  cn,
} from "@inkade/ui";
import { PencilIcon, TableCellsMergeIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { inkadeNotifier } from "../../../features/shell/notifier.ts";
import {
  canApplyTagRewrite,
  normalizeTag,
  planTagRewrite,
  type TagGovernanceMode,
  type TagRewriteInput,
} from "./tag-rewrite.ts";

export interface TagGovernanceDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly sourceTag: string;
  readonly availableTags: readonly string[];
}

function TagGovernanceModeFields({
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
        <p className={cn("rounded-lg border border-warning/40 bg-warning/8 px-3 py-2 text-xs text-warning-text")}>
          {t("settings.tagsClearHint", { tag: sourceTag })}
        </p>
      ) : null}
    </>
  );
}

function TagGovernanceHints(): React.ReactElement {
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

type Translate = ReturnType<typeof useInkadeTranslation>["t"];

function resolveConfirmCopy(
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

/**
 * Rewrites the tag across every active document (server-authoritative: list by tag, then PATCH
 * tags per document) and refreshes both the workspace summary and the document collections.
 */
function useTagRewriteMutation(options: { readonly onApplied: (affected: number) => void }) {
  const { t } = useInkadeTranslation();
  return useInkadeMutation(
    {
      mutationFn: async (client, input: TagRewriteInput) => {
        const documents = await client.documents.list({ tag: input.sourceTag, limit: 500 });
        const plan = planTagRewrite(documents, input);
        for (const step of plan) {
          await client.documents.update(step.documentId, { tags: [...step.tags] });
        }
        return { affected: plan.length, scanned: documents.length };
      },
      onSuccessInvalidate: ({ queryClient }) => [
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() }),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() }),
      ],
    },
    {
      onSuccess: (result) => {
        options.onApplied(result.affected);
        inkadeNotifier.success(t("settings.tagsGovernanceSuccessToast", { count: result.affected }));
      },
      onError: (err) => inkadeNotifier.error(t("settings.tagsGovernanceFailedToast"), err),
    },
  );
}

export function TagGovernanceDialog({
  open,
  onOpenChange,
  sourceTag,
  availableTags,
}: TagGovernanceDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [mode, setMode] = useState<TagGovernanceMode>("rename");
  const [renameDraft, setRenameDraft] = useState(sourceTag);
  const [mergeTarget, setMergeTarget] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [affectedCount, setAffectedCount] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    setMode("rename");
    setRenameDraft(sourceTag);
    setMergeTarget("");
    setAffectedCount(null);
  }, [open, sourceTag]);

  const mergeOptions = useMemo(
    () => availableTags.filter((tag) => tag !== sourceTag),
    [availableTags, sourceTag],
  );

  const rewriteInput: TagRewriteInput = useMemo(
    () => ({ mode, sourceTag, nextTag: mode === "merge" ? mergeTarget : renameDraft }),
    [mergeTarget, mode, renameDraft, sourceTag],
  );
  const canApply = canApplyTagRewrite(rewriteInput);

  const rewriteMutation = useTagRewriteMutation({
    onApplied: (affected) => {
      setConfirmOpen(false);
      setAffectedCount(affected);
      onOpenChange(false);
    },
  });

  const confirmCopy = resolveConfirmCopy(t, rewriteInput);

  return (
    <>
      <Dialog onOpenChange={onOpenChange} open={open}>
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <PencilIcon className="size-4 text-primary" />
              <span>{t("settings.tagsGovernanceTitle", { tag: sourceTag })}</span>
            </DialogTitle>
            <DialogDescription>{t("settings.tagsGovernanceDesc")}</DialogDescription>
          </DialogHeader>

          <DialogPanel className="flex flex-col gap-3.5">
            <TagPill count={affectedCount ?? undefined} size="sm" tag={sourceTag} tone="tinted" />

            <TagGovernanceModeFields
              mergeOptions={mergeOptions}
              mergeTarget={mergeTarget}
              mode={mode}
              onMergeTargetChange={setMergeTarget}
              onModeChange={setMode}
              onRenameDraftChange={setRenameDraft}
              renameDraft={renameDraft}
              sourceTag={sourceTag}
            />

            <TagGovernanceHints />
          </DialogPanel>

          <DialogFooter>
            <Button onClick={() => onOpenChange(false)} size="sm" type="button" variant="outline">
              {t("common.cancel")}
            </Button>
            <Button
              disabled={!canApply}
              onClick={() => setConfirmOpen(true)}
              size="sm"
              type="button"
            >
              {t("settings.tagsGovernanceReviewAction")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <ConfirmActionDialog
        confirmLabel={confirmCopy.action}
        description={confirmCopy.description}
        destructive={mode === "clear"}
        onConfirm={() => rewriteMutation.mutate(rewriteInput)}
        onOpenChange={setConfirmOpen}
        open={confirmOpen}
        pending={rewriteMutation.isPending}
        testId="tag-governance-confirm"
        title={confirmCopy.title}
      />
    </>
  );
}

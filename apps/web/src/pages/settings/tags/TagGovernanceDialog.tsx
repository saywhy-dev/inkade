import { useInkadeTranslation } from "@inkade/i18n";
import {
  useDeleteTagMutation,
  useInkadeTagImpact,
  useUpdateTagMutation,
} from "@inkade/client-runtime";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  TagPill,
  isSemanticHue,
  type SemanticHue,
} from "@inkade/ui";
import { ExternalLinkIcon, LibraryIcon, PencilIcon } from "@inkade/ui/icons";
import { Link } from "@tanstack/react-router";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { inkadeNotifier } from "../../../features/shell/notifier.ts";
import { TagColorSwatchPicker } from "./TagColorSwatchPicker.tsx";
import {
  resolveTagGovernanceConfirmCopy,
  TagGovernanceHints,
  TagGovernanceModeFields,
} from "./TagGovernanceModeFields.tsx";
import {
  canApplyTagRewrite,
  normalizeTag,
  type TagGovernanceMode,
  type TagRewriteInput,
} from "./tag-rewrite.ts";

export interface TagGovernanceDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly sourceTag: string;
  readonly sourceColor?: string | null | undefined;
  readonly sourceCount?: number | undefined;
  readonly availableTags: readonly string[];
}

function useTagGovernanceActions({
  sourceColor,
  sourceCount,
  onCloseAll,
  onRollbackColor,
}: {
  readonly sourceColor?: string | null | undefined;
  readonly sourceCount?: number | undefined;
  readonly onCloseAll: () => void;
  readonly onRollbackColor: (prev: SemanticHue | null) => void;
}) {
  const { t } = useInkadeTranslation();

  const colorMutation = useUpdateTagMutation({
    onError: (err) => {
      onRollbackColor(isSemanticHue(sourceColor) ? sourceColor : null);
      inkadeNotifier.error(t("settings.tagsGovernanceFailedToast"), err);
    },
  });

  const updateTagMutation = useUpdateTagMutation({
    onSuccess: (res) => {
      onCloseAll();
      inkadeNotifier.success(
        t("settings.tagsGovernanceSuccessToast", {
          count: res.affectedDocumentCount ?? sourceCount ?? 0,
        }),
      );
    },
    onError: (err) => inkadeNotifier.error(t("settings.tagsGovernanceFailedToast"), err),
  });

  const deleteTagMutation = useDeleteTagMutation({
    onSuccess: (res) => {
      onCloseAll();
      inkadeNotifier.success(
        t("settings.tagsGovernanceSuccessToast", { count: res.affectedDocumentCount }),
      );
    },
    onError: (err) => inkadeNotifier.error(t("settings.tagsGovernanceFailedToast"), err),
  });

  return { colorMutation, updateTagMutation, deleteTagMutation };
}

function TagGovernanceSourceBar({
  sourceTag,
  colorDraft,
  sourceCount,
  onNavigate,
}: {
  readonly sourceTag: string;
  readonly colorDraft: SemanticHue | null;
  readonly sourceCount?: number | undefined;
  readonly onNavigate: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex items-center justify-between gap-2">
      <TagPill
        color={colorDraft ?? undefined}
        count={sourceCount}
        size="md"
        tag={sourceTag}
        tone="tinted"
      />
      {sourceTag ? (
        <Button
          nativeButton={false}
          onClick={onNavigate}
          render={<Link search={{ tag: sourceTag }} to="/library" />}
          size="xs"
          variant="ghost"
        >
          <LibraryIcon className="size-3.5" />
          <span>{t("nav.library")}</span>
          <ExternalLinkIcon className="size-3" />
        </Button>
      ) : null}
    </div>
  );
}

function useTagGovernanceController({
  open,
  onOpenChange,
  sourceTag,
  sourceColor,
  sourceCount,
  availableTags,
}: TagGovernanceDialogProps) {
  const [mode, setMode] = useState<TagGovernanceMode>("rename");
  const [renameDraft, setRenameDraft] = useState(sourceTag);
  const [mergeTarget, setMergeTarget] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [colorDraft, setColorDraft] = useState<SemanticHue | null>(
    isSemanticHue(sourceColor) ? sourceColor : null,
  );

  useEffect(() => {
    if (!open) return;
    setMode("rename");
    setRenameDraft(sourceTag);
    setMergeTarget("");
    setColorDraft(isSemanticHue(sourceColor) ? sourceColor : null);
  }, [open, sourceColor, sourceTag]);

  const mergeOptions = useMemo(
    () => availableTags.filter((tag) => tag !== sourceTag),
    [availableTags, sourceTag],
  );
  const rewriteInput: TagRewriteInput = useMemo(
    () => ({ mode, sourceTag, nextTag: mode === "merge" ? mergeTarget : renameDraft }),
    [mergeTarget, mode, renameDraft, sourceTag],
  );
  const { colorMutation, updateTagMutation, deleteTagMutation } = useTagGovernanceActions({
    sourceColor,
    sourceCount,
    onCloseAll: () => {
      setConfirmOpen(false);
      onOpenChange(false);
    },
    onRollbackColor: setColorDraft,
  });

  const handleSelectColor = (nextColor: SemanticHue | null): void => {
    if (!sourceTag || nextColor === colorDraft) return;
    setColorDraft(nextColor);
    colorMutation.mutate({ tag: sourceTag, input: { color: nextColor } });
  };

  const handleConfirmGovernance = (): void => {
    if (!sourceTag) return;
    if (mode === "clear") {
      deleteTagMutation.mutate(sourceTag);
      return;
    }
    const targetTag = normalizeTag(mode === "merge" ? mergeTarget : renameDraft);
    if (!targetTag) return;
    updateTagMutation.mutate({
      tag: sourceTag,
      input:
        mode === "merge"
          ? { mergeInto: targetTag }
          : {
              renameTo: targetTag,
              displayName: targetTag,
              ...(colorDraft !== null ? { color: colorDraft } : {}),
            },
    });
  };

  return {
    mode,
    setMode,
    renameDraft,
    setRenameDraft,
    mergeTarget,
    setMergeTarget,
    confirmOpen,
    setConfirmOpen,
    colorDraft,
    mergeOptions,
    rewriteInput,
    canApply: canApplyTagRewrite(rewriteInput),
    isColorPending: colorMutation.isPending,
    isMutating: updateTagMutation.isPending || deleteTagMutation.isPending,
    handleSelectColor,
    handleConfirmGovernance,
  };
}

function formatCountOrDash(count: number | null): string | number {
  return count === null ? "—" : count;
}

function TagImpactPreviewCard({
  sourceTag,
  sourceCount,
  enabled,
}: {
  readonly sourceTag: string;
  readonly sourceCount?: number | undefined;
  readonly enabled: boolean;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const normalized = normalizeTag(sourceTag).toLowerCase();
  const impactQuery = useInkadeTagImpact(normalized || undefined, {
    enabled: enabled && Boolean(normalized),
    staleTime: 15_000,
  });

  if (!sourceTag) return null;
  const impact = impactQuery.data;
  const showAdminConfigs = Boolean(impact?.includesWorkspaceConfigs);
  let docsCount: number | null = null;
  if (impact) {
    docsCount = impact.documents;
  } else if (typeof sourceCount === "number") {
    docsCount = sourceCount;
  }
  const tasksCount = impact ? impact.tasks : null;
  const savedViewsCount = impact ? impact.savedViews : null;
  const tokensCount = showAdminConfigs && impact ? impact.apiTokens : null;

  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/25 p-3 text-xs"
      data-testid="tag-impact-preview"
    >
      <div className="font-medium text-foreground">{t("settings.tagsImpactPreviewTitle")}</div>
      {impactQuery.isPending ? (
        <p className="text-[11px] text-muted-foreground">{t("settings.tagsImpactLoading")}</p>
      ) : impactQuery.isError ? (
        <p className="text-[11px] text-destructive-text">{t("tagImpact.loadFailed")}</p>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge size="sm" variant="outline">
            {t("settings.tagsImpactDocs", { count: formatCountOrDash(docsCount) })}
          </Badge>
          <Badge size="sm" variant="outline">
            {t("settings.tagsImpactTasks", { count: formatCountOrDash(tasksCount) })}
          </Badge>
          <Badge size="sm" variant="outline">
            {t("settings.tagsImpactSavedViews", { count: formatCountOrDash(savedViewsCount) })}
          </Badge>
          <Badge size="sm" variant={tokensCount !== null && tokensCount > 0 ? "warning" : "outline"}>
            {t("settings.tagsImpactTokens", {
              count: formatCountOrDash(tokensCount),
            })}
          </Badge>
          {showAdminConfigs && impact ? (
            <>
              <Badge size="sm" variant="outline">
                {t("tagImpact.contextPacks", { count: impact.contextPacks })}
              </Badge>
              <Badge size="sm" variant="outline">
                {t("tagImpact.webhooks", { count: impact.webhooks })}
              </Badge>
              <Badge size="sm" variant="outline">
                {t("tagImpact.briefings", { count: impact.briefings })}
              </Badge>
            </>
          ) : null}
        </div>
      )}
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {t("settings.tagsImpactAtomicNote")}
      </p>
    </div>
  );
}

export function TagGovernanceDialog(props: TagGovernanceDialogProps): React.ReactElement {
  const { open, onOpenChange, sourceTag, sourceCount } = props;
  const { t } = useInkadeTranslation();
  const state = useTagGovernanceController(props);
  const confirmCopy = resolveTagGovernanceConfirmCopy(t, state.rewriteInput);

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
            <TagGovernanceSourceBar
              colorDraft={state.colorDraft}
              onNavigate={() => onOpenChange(false)}
              sourceCount={sourceCount}
              sourceTag={sourceTag}
            />
            <TagColorSwatchPicker
              disabled={state.isColorPending || state.isMutating}
              onSelectColor={state.handleSelectColor}
              selectedColor={state.colorDraft}
            />
            <TagGovernanceModeFields
              mergeOptions={state.mergeOptions}
              mergeTarget={state.mergeTarget}
              mode={state.mode}
              onMergeTargetChange={state.setMergeTarget}
              onModeChange={state.setMode}
              onRenameDraftChange={state.setRenameDraft}
              renameDraft={state.renameDraft}
              sourceTag={sourceTag}
            />
            <TagImpactPreviewCard enabled={open} sourceCount={sourceCount} sourceTag={sourceTag} />
            <TagGovernanceHints />
          </DialogPanel>
          <DialogFooter>
            <Button onClick={() => onOpenChange(false)} size="sm" type="button" variant="outline">
              {t("common.cancel")}
            </Button>
            <Button
              disabled={!state.canApply}
              onClick={() => state.setConfirmOpen(true)}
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
        destructive={state.mode === "clear"}
        onConfirm={state.handleConfirmGovernance}
        onOpenChange={state.setConfirmOpen}
        open={state.confirmOpen}
        pending={state.isMutating}
        testId="tag-governance-confirm"
        title={confirmCopy.title}
      />
    </>
  );
}

import type {
  AdeThreadBinding,
  ApiTokenId,
  ApiTokenRecord,
  BriefingJobId,
  Space,
  SpaceId,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@inkade/ui";
import type React from "react";
import { BriefingSourcesSection, BriefingTargetSection } from "./BriefingDialogSections.tsx";
import type { BriefingDraftState, useBriefingJobs } from "./useBriefingJobs.ts";

export interface BriefingJobDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingJobId: BriefingJobId | null;
  readonly draft: BriefingDraftState;
  readonly setDraft: React.Dispatch<React.SetStateAction<BriefingDraftState>>;
  readonly isAdmin: boolean;
  readonly activeTokens: readonly ApiTokenRecord[];
  readonly activeBindings: readonly AdeThreadBinding[];
  readonly activeSpaces: readonly Space[];
  readonly defaultArticleSpaceId: SpaceId | null;
  readonly contextPacks: ReturnType<typeof useBriefingJobs>["contextPacks"];
  readonly savingPending: boolean;
  readonly onSave: (e: React.FormEvent) => Promise<void>;
}

function BriefingBasicAndExecutionFields({
  draft,
  setDraft,
  isAdmin,
  activeTokens,
  activeBindings,
}: Pick<BriefingJobDialogProps, "draft" | "setDraft" | "isAdmin" | "activeTokens" | "activeBindings">): React.ReactElement {
  const { t } = useInkadeTranslation();
  const selectedTokenLabel =
    draft.tokenRuleId === null
      ? t("briefings.fieldTokenPolicyNone")
      : (activeTokens.find((tk) => tk.id === draft.tokenRuleId)?.name ?? draft.tokenRuleId);
  const selectedBindingLabel =
    draft.bindingId === null
      ? t("briefings.fieldBindingNone")
      : (activeBindings.find((b) => b.id === draft.bindingId)?.title ?? draft.bindingId);

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-medium text-foreground">{t("briefings.fieldName")}</span>
          <Input onChange={(e) => setDraft((p) => ({ ...p, name: e.target.value }))} placeholder={t("briefings.fieldNamePlaceholder")} required size="sm" value={draft.name} />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-medium text-foreground">{t("briefings.fieldDesc")}</span>
          <Input onChange={(e) => setDraft((p) => ({ ...p, description: e.target.value }))} placeholder={t("briefings.fieldDescPlaceholder")} size="sm" value={draft.description} />
        </label>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-medium text-foreground">{t("briefings.fieldCron")}</span>
          <Input onChange={(e) => setDraft((p) => ({ ...p, cronExpr: e.target.value }))} placeholder={t("briefings.fieldCronPlaceholder")} required size="sm" value={draft.cronExpr} />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-medium text-foreground">{t("briefings.fieldTimezone")}</span>
          <Input onChange={(e) => setDraft((p) => ({ ...p, timezone: e.target.value }))} placeholder={t("briefings.fieldTimezonePlaceholder")} required size="sm" value={draft.timezone} />
        </label>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1 text-xs">
          <span className="font-medium text-foreground">{t("briefings.fieldExecutionPath")}</span>
          <div className="flex flex-wrap gap-1.5">
            <Button onClick={() => setDraft((p) => ({ ...p, executionPath: "builtin_rag" }))} size="xs" type="button" variant={draft.executionPath === "builtin_rag" ? "default" : "outline"}>{t("briefings.pathBuiltinRag")}</Button>
            <Button onClick={() => setDraft((p) => ({ ...p, executionPath: "external_ade" }))} size="xs" type="button" variant={draft.executionPath === "external_ade" ? "default" : "outline"}>{t("briefings.pathExternalAde")}</Button>
          </div>
        </div>
        {isAdmin ? (
          <div className="flex flex-col gap-1 text-xs">
            <span className="font-medium text-foreground">{t("briefings.fieldTokenPolicy")}</span>
            <Select onValueChange={(v) => setDraft((p) => ({ ...p, tokenRuleId: v && v !== "__none__" ? (v as ApiTokenId) : null }))} value={draft.tokenRuleId ?? "__none__"}>
              <SelectTrigger size="sm"><SelectValue>{selectedTokenLabel}</SelectValue></SelectTrigger>
              <SelectPopup>
                <SelectItem value="__none__">{t("briefings.fieldTokenPolicyNone")}</SelectItem>
                {activeTokens.map((tk) => <SelectItem key={tk.id} value={tk.id}>{`${tk.name} (${tk.tokenPrefix}…)`}</SelectItem>)}
              </SelectPopup>
            </Select>
            <span className="text-[10px] text-muted-foreground">{t("briefings.tokenPolicyHint")}</span>
          </div>
        ) : null}
      </div>
      {draft.executionPath === "external_ade" ? (
        <div className="flex flex-col gap-1 text-xs">
          <span className="font-medium text-foreground">{t("briefings.fieldBinding")}</span>
          <Select onValueChange={(v) => setDraft((p) => ({ ...p, bindingId: v && v !== "__none__" ? (v as ThreadBindingId) : null }))} value={draft.bindingId ?? "__none__"}>
            <SelectTrigger size="sm"><SelectValue>{selectedBindingLabel}</SelectValue></SelectTrigger>
            <SelectPopup>
              <SelectItem value="__none__">{t("briefings.fieldBindingNone")}</SelectItem>
              {activeBindings.map((b) => <SelectItem key={b.id} value={b.id}>{`${b.title} (${b.adeKind})`}</SelectItem>)}
            </SelectPopup>
          </Select>
        </div>
      ) : null}
      <label className="flex flex-col gap-1 text-xs">
        <span className="font-medium text-foreground">{t("briefings.fieldPrompt")}</span>
        <Textarea className="min-h-20 text-xs" onChange={(e) => setDraft((p) => ({ ...p, promptTemplate: e.target.value }))} placeholder={t("briefings.fieldPromptPlaceholder")} required value={draft.promptTemplate} />
      </label>
    </>
  );
}

export function BriefingJobDialog({
  open,
  onOpenChange,
  editingJobId,
  draft,
  setDraft,
  isAdmin,
  activeTokens,
  activeBindings,
  activeSpaces,
  defaultArticleSpaceId,
  contextPacks,
  savingPending,
  onSave,
}: BriefingJobDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const selectedTargetSpaceLabel =
    draft.targetSpaceId === null
      ? t("briefings.fieldTargetSpace")
      : (activeSpaces.find((s) => s.id === draft.targetSpaceId)?.name ?? draft.targetSpaceId);

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-2xl">
        <form className="flex min-h-0 flex-1 flex-col overflow-hidden" onSubmit={(e) => void onSave(e)}>
          <DialogHeader>
            <DialogTitle>{editingJobId ? t("briefings.dialogEditTitle") : t("briefings.dialogCreateTitle")}</DialogTitle>
            <DialogDescription>{t("briefings.dialogSubtitle")}</DialogDescription>
          </DialogHeader>
          <DialogPanel className="flex flex-col gap-3.5">
            <BriefingBasicAndExecutionFields activeBindings={activeBindings} activeTokens={activeTokens} draft={draft} isAdmin={isAdmin} setDraft={setDraft} />
            <BriefingSourcesSection activeSpaces={activeSpaces} contextPacks={contextPacks} draft={draft} setDraft={setDraft} />
            <BriefingTargetSection activeSpaces={activeSpaces} defaultArticleSpaceId={defaultArticleSpaceId} draft={draft} selectedTargetSpaceLabel={selectedTargetSpaceLabel} setDraft={setDraft} />
          </DialogPanel>
          <DialogFooter>
            <Button onClick={() => onOpenChange(false)} size="sm" type="button" variant="ghost">{t("briefings.cancelBtn")}</Button>
            <Button loading={savingPending} size="sm" type="submit" variant="default">{editingJobId ? t("briefings.saveUpdateBtn") : t("briefings.saveCreateBtn")}</Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

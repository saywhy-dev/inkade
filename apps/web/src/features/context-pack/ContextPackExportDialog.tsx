import { DEFAULT_ADHOC_CONTEXT_MAX_TOKENS, type ContextPackAdhocPromptPreset } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  saveBlob,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@inkade/ui";
import { CopyIcon, DownloadIcon } from "@inkade/ui/icons";
import { useQuery } from "@tanstack/react-query";
import type React from "react";
import { useMemo, useState } from "react";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { ContextPackExportPreview } from "./ContextPackExportPreview.tsx";
import { copyTextToClipboard } from "./clipboard.ts";
import {
  buildContextPackExportFilename,
  composeContextPackExportMarkdown,
  CONTEXT_PACK_PROMPT_TEMPLATES,
} from "./export-format.ts";

const TOKEN_BUDGET_OPTIONS = [8_000, DEFAULT_ADHOC_CONTEXT_MAX_TOKENS, 32_000, 64_000] as const;

function ExportTemplateSelect({
  preset,
  onPresetChange,
}: {
  readonly preset: ContextPackAdhocPromptPreset;
  readonly onPresetChange: (next: ContextPackAdhocPromptPreset) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const active = CONTEXT_PACK_PROMPT_TEMPLATES.find((item) => item.id === preset);

  return (
    <Select
      onValueChange={(next) => {
        const match = CONTEXT_PACK_PROMPT_TEMPLATES.find((item) => item.id === next);
        if (match) onPresetChange(match.id);
      }}
      value={preset}
    >
      <SelectTrigger
        aria-label={t("connect.packExportTemplateHeading")}
        className="h-8 w-full text-xs"
        data-testid="context-pack-export-template-trigger"
        size="sm"
      >
        <SelectValue>{active ? t(active.labelKey) : t("connect.packExportTemplateNone")}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {CONTEXT_PACK_PROMPT_TEMPLATES.map((template) => (
          <SelectItem key={template.id} value={template.id}>
            {t(template.labelKey)}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function TokenBudgetSelect({
  maxTokens,
  onMaxTokensChange,
}: {
  readonly maxTokens: number;
  readonly onMaxTokensChange: (next: number) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Select
      onValueChange={(next) => {
        const parsed = Number.parseInt(next ?? "", 10);
        if (Number.isFinite(parsed)) onMaxTokensChange(parsed);
      }}
      value={String(maxTokens)}
    >
      <SelectTrigger
        aria-label={t("connect.packExportBudgetLabel")}
        className="h-8 w-full text-xs"
        data-testid="context-pack-export-budget-trigger"
        size="sm"
      >
        <SelectValue>{maxTokens.toLocaleString()}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {TOKEN_BUDGET_OPTIONS.map((option) => (
          <SelectItem key={option} value={String(option)}>
            {option.toLocaleString()}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export interface ContextPackExportDialogProps {
  readonly open: boolean;
}

/**
 * Zero-key ContextPack export: renders an ephemeral pack through the server-side scope/trust gates
 * and hands the user markdown ready to paste into Claude / ChatGPT / Cursor.
 */
export function ContextPackExportDialog({ open }: ContextPackExportDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const draft = useWorkspaceShellStore((s) => s.contextPackExportDraft);
  const closeContextPackExport = useWorkspaceShellStore((s) => s.closeContextPackExport);
  const [preset, setPreset] = useState<ContextPackAdhocPromptPreset>("none");
  const [maxTokens, setMaxTokens] = useState<number>(DEFAULT_ADHOC_CONTEXT_MAX_TOKENS);

  const request = useMemo(
    () => (draft ? { ...draft.input, maxTokens, promptPreset: preset } : null),
    [draft, maxTokens, preset],
  );

  const renderQuery = useQuery({
    queryKey: request
      ? inkadeQueryKeys.contextPackAdhoc(request)
      : [...inkadeQueryKeys.contextPackPrefix(), "adhoc", null],
    queryFn: () => {
      if (!request) throw new Error("context-pack export request missing");
      return client.contextPacks.renderAdhoc(request);
    },
    enabled: request !== null && open,
    retry: false,
    staleTime: 30_000,
  });

  const markdown = useMemo(() => {
    if (!renderQuery.data) return "";
    return composeContextPackExportMarkdown({ markdown: renderQuery.data.markdown, preset, t });
  }, [preset, renderQuery.data, t]);

  const includedCount = renderQuery.data?.includedCount ?? 0;

  const handleCopy = async (): Promise<void> => {
    try {
      const copied = await copyTextToClipboard(markdown);
      if (copied) {
        inkadeNotifier.success(t("connect.packExportCopiedToast", { count: markdown.length }));
        return;
      }
      inkadeNotifier.error(t("connect.packExportCopyFailedToast"));
    } catch (err) {
      inkadeNotifier.error(t("connect.packExportCopyFailedToast"), err);
    }
  };

  const handleDownload = (): void => {
    saveBlob(
      new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
      buildContextPackExportFilename(draft?.title ?? ""),
    );
    inkadeNotifier.success(t("connect.packExportDownloadedToast"));
  };

  const canExport = markdown.length > 0 && includedCount > 0;

  return (
    <Dialog onOpenChange={(nextOpen) => { if (!nextOpen) closeContextPackExport(); }} open={open}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("connect.packExportDialogTitle")}</DialogTitle>
          <DialogDescription>
            {draft ? `${draft.title} · ${t("connect.packExportDialogDesc")}` : t("connect.packExportDialogDesc")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <ExportTemplateSelect onPresetChange={setPreset} preset={preset} />
            <TokenBudgetSelect maxTokens={maxTokens} onMaxTokensChange={setMaxTokens} />
          </div>
          <ContextPackExportPreview
            data={renderQuery.data ?? null}
            isError={renderQuery.isError}
            isFetching={renderQuery.isFetching}
            markdown={markdown}
            note={draft?.note}
          />
        </DialogPanel>
        <DialogFooter>
          <Button onClick={() => closeContextPackExport()} size="sm" variant="ghost">
            {t("common.close")}
          </Button>
          <Button
            data-testid="context-pack-export-download-btn"
            disabled={!canExport}
            onClick={handleDownload}
            size="sm"
            variant="outline"
          >
            <DownloadIcon className="size-3.5" />
            <span>{t("connect.packExportDownloadBtn")}</span>
          </Button>
          <Button
            data-testid="context-pack-export-copy-btn"
            disabled={!canExport}
            onClick={() => void handleCopy()}
            size="sm"
          >
            <CopyIcon className="size-3.5" />
            <span>{t("connect.packExportCopyBtn")}</span>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

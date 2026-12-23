import {
  asDocumentId,
  DEFAULT_ADHOC_CONTEXT_MAX_TOKENS,
  type ContextPackAdhocPromptPreset,
  type DocumentRecord,
  type RenderAdhocContextPackInput,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, isInkadeApiError, isLikelyNetworkError } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useInkadeWhoami } from "@inkade/client-runtime";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  InlineCallout,
  saveBlob,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@inkade/ui";
import { CopyIcon, DownloadIcon, ExternalLinkIcon } from "@inkade/ui/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { ContextPackExportPreview } from "./ContextPackExportPreview.tsx";
import { copyTextToClipboard } from "./clipboard.ts";
import {
  buildContextPackExportFilename,
  composeContextPackExportMarkdown,
  CONTEXT_PACK_PROMPT_TEMPLATES,
} from "./export-format.ts";

function isPermissionOrNotFoundError(error: unknown): boolean {
  if (isInkadeApiError(error)) {
    return (
      error.status === 401 ||
      error.status === 403 ||
      error.status === 404 ||
      error.code === "UNAUTHORIZED" ||
      error.code === "FORBIDDEN" ||
      error.code === "NOT_FOUND"
    );
  }
  if (typeof error === "object" && error !== null) {
    const status = "status" in error ? error.status : undefined;
    const code = "code" in error ? error.code : undefined;
    return (
      status === 401 ||
      status === 403 ||
      status === 404 ||
      code === "UNAUTHORIZED" ||
      code === "FORBIDDEN" ||
      code === "NOT_FOUND"
    );
  }
  return false;
}

const TOKEN_BUDGET_OPTIONS = [8_000, DEFAULT_ADHOC_CONTEXT_MAX_TOKENS, 32_000, 64_000] as const;

function buildLocalFallbackContextPack(
  queryClient: ReturnType<typeof useQueryClient>,
  documentIds: readonly string[] | undefined,
): { readonly markdown: string; readonly includedCount: number } {
  if (!documentIds || documentIds.length === 0) return { markdown: "", includedCount: 0 };
  const sections: string[] = [];
  let includedCount = 0;
  for (const rawId of documentIds) {
    const detail = queryClient.getQueryData<DocumentRecord>(
      inkadeQueryKeys.document(asDocumentId(rawId)),
    );
    if (!detail) continue;
    const rawBody = detail.contentMarkdown?.trim();
    const fallbackText = detail.contentText?.trim();
    let body = "";
    if (rawBody) {
      body = rawBody;
    } else if (fallbackText) {
      body = fallbackText;
    }
    if (!body) continue;
    sections.push(`# ${detail.title}\n\n${body}`);
    includedCount += 1;
  }
  return { markdown: sections.join("\n\n---\n\n"), includedCount };
}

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
 * Unified zero-key ContextPack export & handoff dialog:
 * 1. Review selected scope (recomputed whenever selection or effective permissions change)
 * 2. Optional prompt preset, custom instruction, token budget & truncation preview
 * 3. Copy / Download (with explicit "copy != send" boundary and offline fallback) / Online handoff
 */
export function ContextPackExportDialog({ open }: ContextPackExportDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const whoamiQuery = useInkadeWhoami({ enabled: open });
  const draft = useWorkspaceShellStore((s) => s.contextPackExportDraft);
  const closeContextPackExport = useWorkspaceShellStore((s) => s.closeContextPackExport);
  const openDispatchAdeDialog = useWorkspaceShellStore((s) => s.openDispatchAdeDialog);
  const [preset, setPreset] = useState<ContextPackAdhocPromptPreset>("none");
  const [customInstruction, setCustomInstruction] = useState("");
  const [maxTokens, setMaxTokens] = useState<number>(DEFAULT_ADHOC_CONTEXT_MAX_TOKENS);
  const draftResetKey = draft
    ? `${draft.source}:${draft.title}:${(draft.input.documentIds ?? []).join(",")}`
    : "";

  useEffect(() => {
    if (!open) return;
    setPreset("none");
    setCustomInstruction("");
    setMaxTokens(DEFAULT_ADHOC_CONTEXT_MAX_TOKENS);
  }, [draftResetKey, open]);

  const scopeFingerprint = useMemo(() => {
    const summary = whoamiQuery.data?.effectiveSummary;
    if (!summary) return "anon";
    return JSON.stringify({
      permission: summary.permission,
      allowedSpaceIds: summary.allowedSpaceIds,
      includeDescendants: summary.includeDescendants,
      tagAllowlist: summary.tagAllowlist,
      allowedEntityTypes: summary.allowedEntityTypes,
      allowedTrustTiers: summary.allowedTrustTiers,
      denyHardDelete: summary.denyHardDelete,
    });
  }, [whoamiQuery.data?.effectiveSummary]);

  const request = useMemo<RenderAdhocContextPackInput | null>(
    () => (draft ? { ...draft.input, maxTokens } : null),
    [draft, maxTokens],
  );

  const renderQuery = useQuery({
    queryKey: request
      ? [...inkadeQueryKeys.contextPackAdhoc(request), scopeFingerprint]
      : [...inkadeQueryKeys.contextPackPrefix(), "adhoc", null, scopeFingerprint],
    queryFn: ({ signal }) => {
      if (!request) throw new Error("context-pack export request missing");
      return client.contextPacks.renderAdhoc(request, { signal });
    },
    enabled: request !== null && open,
    retry: false,
    staleTime: 30_000,
  });

  const isPermissionDenied = renderQuery.isError && isPermissionOrNotFoundError(renderQuery.error);

  const offlineFallback = useMemo(() => {
    if (!renderQuery.isError || !open || isPermissionDenied) {
      return { markdown: "", includedCount: 0 };
    }
    if (!isLikelyNetworkError(renderQuery.error)) {
      return { markdown: "", includedCount: 0 };
    }
    return buildLocalFallbackContextPack(queryClient, draft?.input.documentIds);
  }, [draft?.input.documentIds, isPermissionDenied, open, queryClient, renderQuery.error, renderQuery.isError]);
  const offlineFallbackMarkdown = offlineFallback.markdown;

  const markdown = useMemo(() => {
    let rawBody = "";
    if (renderQuery.isError) {
      rawBody = offlineFallbackMarkdown;
    } else if (renderQuery.data) {
      rawBody = renderQuery.data.markdown;
    }
    if (!rawBody) return "";
    return composeContextPackExportMarkdown({
      markdown: rawBody,
      preset,
      customInstruction,
      t,
    });
  }, [customInstruction, offlineFallbackMarkdown, preset, renderQuery.data, renderQuery.isError, t]);

  let includedCount = 0;
  if (!renderQuery.isError && renderQuery.data) {
    includedCount = renderQuery.data.includedCount;
  } else if (offlineFallbackMarkdown) {
    includedCount = offlineFallback.includedCount;
  }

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

  const singleDocId =
    draft?.input.documentIds && draft.input.documentIds.length === 1
      ? draft.input.documentIds[0]
      : undefined;

  const handleHandoff = (): void => {
    if (!singleDocId || !draft) return;
    closeContextPackExport();
    openDispatchAdeDialog({
      target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: asDocumentId(singleDocId) },
      title: draft.title,
      excerpt: customInstruction.trim() || draft.title,
    });
  };

  const canExport = !isPermissionDenied && markdown.length > 0 && includedCount > 0;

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
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium text-muted-foreground" data-testid="context-pack-export-steps">
            <span>{t("connect.packExportStepScope")}</span>
            <span>→</span>
            <span>{t("connect.packExportStepPrompt")}</span>
            <span>→</span>
            <span>{t("connect.packExportStepAction")}</span>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <ExportTemplateSelect onPresetChange={setPreset} preset={preset} />
            <TokenBudgetSelect maxTokens={maxTokens} onMaxTokensChange={setMaxTokens} />
          </div>

          <label className="flex flex-col gap-1 text-xs">
            <span className="text-[11px] font-medium text-muted-foreground">
              {t("connect.packExportCustomInstructionLabel")}
            </span>
            <Textarea
              className="min-h-14 text-xs"
              data-testid="context-pack-export-custom-instruction"
              onChange={(e) => setCustomInstruction(e.target.value)}
              placeholder={t("connect.packExportCustomInstructionPlaceholder")}
              value={customInstruction}
            />
          </label>

          <ContextPackExportPreview
            data={renderQuery.isError ? null : (renderQuery.data ?? null)}
            isError={renderQuery.isError}
            isFetching={renderQuery.isFetching}
            markdown={markdown}
            note={draft?.note}
            offlineFallbackMarkdown={offlineFallbackMarkdown}
            permissionDenied={isPermissionDenied}
          />

          <InlineCallout testId="context-pack-copy-boundary-note" tone="info">
            {singleDocId
              ? `${t("connect.packExportCopyNotSendNotice")} ${t("connect.packExportHandoffDesc")}`
              : t("connect.packExportCopyNotSendNotice")}
          </InlineCallout>
        </DialogPanel>
        <DialogFooter>
          <Button onClick={() => closeContextPackExport()} size="sm" variant="ghost">
            {t("common.close")}
          </Button>
          {singleDocId ? (
            <Button
              data-testid="context-pack-export-handoff-btn"
              onClick={handleHandoff}
              size="sm"
              variant="outline"
            >
              <ExternalLinkIcon className="size-3.5" />
              <span>{t("connect.packExportHandoffBtn")}</span>
            </Button>
          ) : null}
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

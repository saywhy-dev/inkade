import type { DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useState } from "react";
import { InlineCallout } from "@inkade/ui/composites";
import { Badge, Button, Card, Skeleton } from "@inkade/ui/primitives";
import {
  CopyIcon,
  ExternalLinkIcon,
  PlugIcon,
  RefreshIcon,
  SettingsIcon,
  ShieldCheckIcon,
} from "@inkade/ui/icons";
import type { PopupConnectionState, PopupExtractionState } from "../stores/popup-store.ts";

type PopupReceiptKind = "draft" | "queued" | "saved" | "attention";

export interface PopupReceiptState {
  readonly kind: PopupReceiptKind;
  readonly message: string;
  readonly docId?: DocumentId | undefined;
  readonly spaceName?: string | undefined;
}

function isGrantableHttpUrl(url: string | undefined): boolean {
  if (!url) return false;
  return /^https?:\/\//i.test(url);
}

function isAuthErrorText(error: string): boolean {
  return /401|unauthoriz|token|auth|登录|令牌/i.test(error);
}

export interface PopupNoticeCardsProps {
  readonly settingsLoaded: boolean;
  readonly isConfigured: boolean;
  readonly connection: PopupConnectionState;
  readonly extraction: PopupExtractionState;
  readonly hasActiveTab: boolean;
  readonly activeTabUrl?: string | undefined;
  readonly activeTabTitle?: string | undefined;
  readonly missingHostPermission: boolean;
  readonly lookupFailed?: boolean | undefined;
  readonly existingDocId?: DocumentId | undefined;
  readonly existingDocTitle?: string | undefined;
  readonly existingHighlightsCount: number;
  readonly receipt?: PopupReceiptState | null | undefined;
  readonly onOneClickPair: () => void;
  readonly onOpenOptions: (section?: string) => void;
  readonly onRetryConnect: () => void;
  readonly onRetryExtract: () => void;
  readonly onRetryLookup?: (() => void) | undefined;
  readonly onGrantHostPerm: () => void;
  readonly onOpenDoc: (docId: DocumentId) => void;
}

function resolveReceiptBadgeVariant(
  kind: PopupReceiptKind,
): "success" | "destructive" | "warning" {
  if (kind === "saved") return "success";
  if (kind === "attention") return "destructive";
  return "warning";
}

function resolveReceiptBadgeLabel(
  receipt: PopupReceiptState,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (receipt.kind === "saved") {
    return t("clipper.receiptSavedToSpace", { space: receipt.spaceName || "Inkade" });
  }
  if (receipt.kind === "queued") return t("clipper.receiptQueuedOffline");
  if (receipt.kind === "draft") return t("clipper.receiptDraftLocal");
  return t("clipper.receiptNeedsAttention");
}

export function PopupNoticeCards({
  settingsLoaded,
  isConfigured,
  connection,
  extraction,
  hasActiveTab,
  activeTabUrl,
  activeTabTitle,
  missingHostPermission,
  lookupFailed = false,
  existingDocId,
  existingDocTitle,
  existingHighlightsCount,
  receipt,
  onOneClickPair,
  onOpenOptions,
  onRetryConnect,
  onRetryExtract,
  onRetryLookup,
  onGrantHostPerm,
  onOpenDoc,
}: PopupNoticeCardsProps) {
  const { t } = useInkadeTranslation();
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const canGrantHostPerm = missingHostPermission && isGrantableHttpUrl(activeTabUrl);
  const authExpired = connection.status === "error" && isAuthErrorText(connection.error);

  const handleCopyFallbackLink = () => {
    if (!activeTabUrl) return;
    const text = activeTabTitle ? `${activeTabTitle}\n${activeTabUrl}` : activeTabUrl;
    setCopyStatus("idle");
    void (async () => {
      try {
        const clipboard = navigator.clipboard;
        if (!clipboard || typeof clipboard.writeText !== "function") {
          throw new Error("Clipboard API unavailable");
        }
        await clipboard.writeText(text);
        setCopyStatus("copied");
      } catch (err) {
        console.warn("[Inkade Clipper] Failed to copy fallback link:", err);
        setCopyStatus("failed");
      }
    })();
  };

  return (
    <>
      {receipt ? (
        <Card className="min-w-0 gap-1.5 rounded-lg px-3 py-2" data-testid={`popup-receipt-${receipt.kind}`}>
          <div className="flex min-w-0 items-center justify-between gap-2">
            <Badge
              className="shrink-0"
              size="sm"
              variant={resolveReceiptBadgeVariant(receipt.kind)}
            >
              {resolveReceiptBadgeLabel(receipt, t)}
            </Badge>
            {(() => {
              const receiptDocId = receipt.docId;
              if (!receiptDocId) return null;
              return (
                <Button
                  className="h-auto shrink-0 px-1 py-0 text-xs"
                  onClick={() => onOpenDoc(receiptDocId)}
                  size="xs"
                  variant="link"
                >
                  <span>{t("clipper.openInInkade")}</span>
                  <ExternalLinkIcon className="size-3" />
                </Button>
              );
            })()}
          </div>
          <span className="break-words text-xs text-muted-foreground">{receipt.message}</span>
        </Card>
      ) : null}

      {settingsLoaded && !isConfigured ? (
        <Card className="gap-2 rounded-lg px-3 py-3">
          <strong className="text-[13px] font-semibold text-foreground">
            {t("clipper.setupPromptTitle")}
          </strong>
          <span className="text-xs text-muted-foreground">{t("clipper.setupPromptDesc")}</span>
          <div className="flex items-center gap-2">
            <Button className="flex-1" onClick={onOneClickPair} size="sm">
              <PlugIcon className="size-3.5" />
              <span>{t("clipper.oneClickPairBtn")}</span>
            </Button>
            <Button onClick={() => onOpenOptions("connection")} size="sm" variant="outline">
              <SettingsIcon className="size-3.5" />
              <span>{t("clipper.openSettingsBtn")}</span>
            </Button>
          </div>
        </Card>
      ) : null}

      {isConfigured && connection.status === "error" ? (
        <Card className="gap-2 rounded-lg px-3 py-2.5">
          {authExpired ? (
            <strong className="text-xs font-semibold text-destructive-text">
              {t("clipper.setupAuthExpiredTitle")}
            </strong>
          ) : null}
          <span className="break-words text-xs leading-relaxed text-destructive-text">
            {authExpired
              ? t("clipper.setupAuthExpiredDesc")
              : t("clipper.connectionFailed", { error: connection.error })}
          </span>
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {authExpired ? (
              <Button onClick={onOneClickPair} size="xs" variant="outline">
                <PlugIcon className="size-3" />
                <span>{t("clipper.oneClickPairBtn")}</span>
              </Button>
            ) : null}
            <Button onClick={() => onOpenOptions("connection")} size="xs" variant="outline">
              <SettingsIcon className="size-3" />
              <span>{t("clipper.openSettingsBtn")}</span>
            </Button>
            <Button onClick={onRetryConnect} size="xs" variant="outline">
              <RefreshIcon className="size-3" />
              <span>{t("common.retry")}</span>
            </Button>
          </div>
        </Card>
      ) : null}

      {extraction.status === "restricted" ? (
        <Card className="gap-1.5 rounded-lg px-3 py-2.5">
          <span className="text-xs text-muted-foreground">
            {hasActiveTab ? t("clipper.restrictedTabHint") : t("clipper.noActiveTabEmpty")}
          </span>
        </Card>
      ) : null}

      {extraction.status === "failed" && hasActiveTab ? (
        <Card className="gap-2 rounded-lg px-3 py-2.5">
          <span className="text-xs text-muted-foreground">
            {t("clipper.extractFailedRetryHint")}
          </span>
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {activeTabUrl ? (
              <Button onClick={handleCopyFallbackLink} size="xs" variant="outline">
                <CopyIcon className="size-3" />
                <span>{t("clipper.extractFailedCopyHint")}</span>
              </Button>
            ) : null}
            <Button onClick={onRetryExtract} size="xs" variant="outline">
              <RefreshIcon className="size-3" />
              <span>{t("common.retry")}</span>
            </Button>
          </div>
          {copyStatus === "copied" ? (
            <span className="text-[11px] text-success-text" role="status">
              {t("clipper.clipboardCopySuccess")}
            </span>
          ) : null}
          {copyStatus === "failed" ? (
            <span className="text-[11px] text-destructive-text" role="alert">
              {t("clipper.clipboardCopyFailed")}
            </span>
          ) : null}
        </Card>
      ) : null}

      {canGrantHostPerm ? (
        <InlineCallout
          actions={
            <Button onClick={onGrantHostPerm} size="xs" variant="outline">
              <ShieldCheckIcon className="size-3" />
              <span>{t("clipper.requestHostPermBtn")}</span>
            </Button>
          }
          className="px-2.5 py-2"
          tone="warning"
        >
          <span className="truncate text-[11.5px]">{t("clipper.requestHostPermBtn")}</span>
        </InlineCallout>
      ) : null}

      {isConfigured && lookupFailed && !existingDocId ? (
        <InlineCallout
          actions={
            onRetryLookup ? (
              <Button onClick={onRetryLookup} size="xs" variant="outline">
                <RefreshIcon className="size-3" />
                <span>{t("clipper.clipLookupRetryBtn")}</span>
              </Button>
            ) : null
          }
          className="px-2.5 py-2"
          data-testid="popup-lookup-failed-notice"
          tone="warning"
        >
          <div className="flex min-w-0 flex-col gap-0.5 text-[11.5px]">
            <strong className="font-semibold text-foreground">
              {t("clipper.clipLookupFailedTitle")}
            </strong>
            <span className="text-muted-foreground">{t("clipper.clipLookupFailedDesc")}</span>
          </div>
        </InlineCallout>
      ) : null}

      {existingDocId ? (
        <Card className="min-w-0 gap-1.5 rounded-lg px-3 py-2">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <Badge
                className="max-w-full min-w-0 shrink overflow-hidden tabular-nums"
                size="sm"
                variant="success"
              >
                <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
                <span className="min-w-0 truncate">
                  {existingDocTitle
                    ? t("clipper.popupExistingSummary", {
                        title: existingDocTitle,
                        highlights: existingHighlightsCount,
                      })
                    : t("clipper.sidePanelStatusClipped", { count: existingHighlightsCount })}
                </span>
              </Badge>
            </div>
            <Button
              className="h-auto shrink-0 px-1 py-0 text-xs"
              onClick={() => onOpenDoc(existingDocId)}
              size="xs"
              variant="link"
            >
              <span>{t("clipper.openInInkade")}</span>
              <ExternalLinkIcon className="size-3" />
            </Button>
          </div>
        </Card>
      ) : null}

      {extraction.status === "extracting" ? (
        <Card className="gap-2.5 rounded-lg px-3 py-3">
          <Skeleton className="h-4 w-3/4 rounded-md" />
          <Skeleton className="h-7 w-full rounded-md" />
          <div className="grid grid-cols-2 gap-2">
            <Skeleton className="h-7 rounded-md" />
            <Skeleton className="h-7 rounded-md" />
          </div>
          <Skeleton className="h-8 w-full rounded-md" />
        </Card>
      ) : null}
    </>
  );
}

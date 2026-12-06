import type { DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { InlineCallout } from "@inkade/ui/composites";
import { Badge, Button, Card, Skeleton } from "@inkade/ui/primitives";
import {
  ExternalLinkIcon,
  PlugIcon,
  RefreshIcon,
  SettingsIcon,
  ShieldCheckIcon,
} from "@inkade/ui/icons";
import type { PopupConnectionState, PopupExtractionState } from "../stores/popup-store.ts";

export interface PopupNoticeCardsProps {
  readonly settingsLoaded: boolean;
  readonly isConfigured: boolean;
  readonly connection: PopupConnectionState;
  readonly extraction: PopupExtractionState;
  readonly hasActiveTab: boolean;
  readonly activeTabUrl?: string | undefined;
  readonly missingHostPermission: boolean;
  readonly existingDocId?: DocumentId | undefined;
  readonly existingDocTitle?: string | undefined;
  readonly existingHighlightsCount: number;
  readonly onOneClickPair: () => void;
  readonly onOpenOptions: (section?: string) => void;
  readonly onRetryConnect: () => void;
  readonly onRetryExtract: () => void;
  readonly onGrantHostPerm: () => void;
  readonly onOpenDoc: (docId: DocumentId) => void;
}

export function PopupNoticeCards({
  settingsLoaded,
  isConfigured,
  connection,
  extraction,
  hasActiveTab,
  activeTabUrl,
  missingHostPermission,
  existingDocId,
  existingDocTitle,
  existingHighlightsCount,
  onOneClickPair,
  onOpenOptions,
  onRetryConnect,
  onRetryExtract,
  onGrantHostPerm,
  onOpenDoc,
}: PopupNoticeCardsProps) {
  const { t } = useInkadeTranslation();

  return (
    <>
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
          <span className="break-words text-xs leading-relaxed text-destructive-text">
            {t("clipper.connectionFailed", { error: connection.error })}
          </span>
          <div className="flex items-center justify-end gap-1.5">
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
          <span className="text-xs text-muted-foreground">{t("clipper.noActiveTab")}</span>
        </Card>
      ) : null}

      {extraction.status === "failed" && hasActiveTab ? (
        <Card className="gap-2 rounded-lg px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              {t("clipper.extractFailedRetryHint")}
            </span>
            <Button onClick={onRetryExtract} size="xs" variant="outline">
              <RefreshIcon className="size-3" />
              <span>{t("common.retry")}</span>
            </Button>
          </div>
        </Card>
      ) : null}

      {missingHostPermission && activeTabUrl ? (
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

      {existingDocId ? (
        <Card className="min-w-0 gap-1.5 rounded-lg px-3 py-2">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <Badge
                className="ink-badge ok max-w-full min-w-0 shrink overflow-hidden tabular-nums"
                size="sm"
                variant="outline"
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

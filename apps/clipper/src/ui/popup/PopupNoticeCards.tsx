import type { DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Card, Skeleton } from "@inkade/ui/primitives";
import { PlugCircleIcon } from "@solar-icons/react/linear/plug-circle";
import { RefreshIcon } from "@solar-icons/react/linear/refresh";
import { SettingsIcon } from "@solar-icons/react/linear/settings";
import { ShieldCheckIcon } from "@solar-icons/react/linear/shield-check";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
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
  readonly existingHighlightsCount: number;
  readonly onOneClickPair: () => void;
  readonly onOpenOptions: () => void;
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
              <PlugCircleIcon className="size-3.5" />
              <span>{t("clipper.oneClickPairBtn")}</span>
            </Button>
            <Button onClick={onOpenOptions} size="sm" variant="outline">
              <SettingsIcon className="size-3.5" />
              <span>{t("clipper.openSettingsBtn")}</span>
            </Button>
          </div>
        </Card>
      ) : null}

      {isConfigured && connection.status === "error" ? (
        <Card className="gap-2 rounded-lg px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-xs text-destructive-text">
              {t("clipper.connectionFailed", { error: connection.error })}
            </span>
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
            <span className="text-xs text-muted-foreground">{t("clipper.extractFailedRetryHint")}</span>
            <Button onClick={onRetryExtract} size="xs" variant="outline">
              <RefreshIcon className="size-3" />
              <span>{t("common.retry")}</span>
            </Button>
          </div>
        </Card>
      ) : null}

      {missingHostPermission && activeTabUrl ? (
        <Button onClick={onGrantHostPerm} size="sm" variant="outline">
          <ShieldCheckIcon className="size-3.5" />
          <span>{t("clipper.requestHostPermBtn")}</span>
        </Button>
      ) : null}

      {existingDocId ? (
        <Card className="gap-1.5 rounded-lg px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <Badge className="ink-badge ok tabular-nums" size="sm" variant="outline">
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
              <span>
                {t("clipper.sidePanelStatusClipped", { count: existingHighlightsCount })}
              </span>
            </Badge>
            <Button
              className="h-auto px-1 py-0 text-xs"
              onClick={() => onOpenDoc(existingDocId)}
              size="xs"
              variant="link"
            >
              <span>{t("clipper.openInInkade")}</span>
              <SquareTopDownIcon className="size-3" />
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

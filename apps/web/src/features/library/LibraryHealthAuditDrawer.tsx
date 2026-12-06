import {
  WORKSPACE_HEALTH_ISSUE_KINDS,
  type DocumentId,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Drawer,
  DrawerHeader,
  DrawerPopup,
  DrawerTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  ScrollArea,
  Spinner,
} from "@inkade/ui";
import { ArchiveIcon } from "@solar-icons/react/linear/archive";
import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import { RefreshIcon } from "@solar-icons/react/linear/refresh";
import { ShieldCheckIcon } from "@solar-icons/react/linear/shield-check";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import type React from "react";
import {
  HEALTH_ACTION_LABEL_KEYS,
  HEALTH_FINDING_KIND_META,
  useLibraryHealthAudit,
} from "./hooks/useLibraryHealthAudit.ts";

export interface LibraryHealthAuditDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly spaceId?: SpaceId | undefined;
  readonly spaceName?: string | undefined;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
}

export function LibraryHealthAuditDrawer({
  open,
  onOpenChange,
  spaceId,
  spaceName,
  onOpenDocument,
}: LibraryHealthAuditDrawerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    scanResult,
    isScanning,
    rescan,
    lastBatch,
    applyingFindingId,
    applyFinding,
    isRollingBack,
    rollbackLastBatch,
  } = useLibraryHealthAudit({ open, spaceId });

  return (
    <Drawer onOpenChange={onOpenChange} open={open} position="right">
      <DrawerPopup
        className="flex w-[92vw] max-w-lg flex-col overflow-hidden p-0"
        data-testid="library-health-audit-drawer"
        variant="straight"
      >
        <DrawerHeader className="flex flex-row items-center justify-between gap-2 border-b border-border px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <ShieldCheckIcon className="size-4 shrink-0 text-primary" />
            <div className="min-w-0">
              <DrawerTitle className="truncate text-sm font-semibold">
                {t("healthAudit.drawerTitle")}
              </DrawerTitle>
              <p className="truncate text-[11px] text-muted-foreground">
                {spaceName
                  ? t("healthAudit.scopeSpaceDesc", { space: spaceName })
                  : t("healthAudit.scopeWorkspaceDesc")}
              </p>
            </div>
          </div>
          <Button
            disabled={isScanning}
            loading={isScanning}
            onClick={rescan}
            size="xs"
            type="button"
            variant="outline"
          >
            <RefreshIcon className="size-3.5" />
            <span>{t("healthAudit.rescanBtn")}</span>
          </Button>
        </DrawerHeader>

        {lastBatch && (
          <div
            className="flex items-center justify-between gap-2 border-b border-primary/20 bg-primary/5 px-4 py-2 text-xs"
            data-testid="health-audit-undo-banner"
          >
            <span className="min-w-0 truncate text-foreground">{lastBatch.summary}</span>
            <Button
              data-testid="health-audit-undo-btn"
              disabled={isRollingBack}
              loading={isRollingBack}
              onClick={rollbackLastBatch}
              size="xs"
              type="button"
              variant="outline"
            >
              {t("healthAudit.undoLastBatchBtn")}
            </Button>
          </div>
        )}

        <ScrollArea className="min-h-0 flex-1">
          <div className="flex flex-col gap-3 p-4">
            {isScanning && !scanResult ? (
              <div className="flex flex-col items-center justify-center gap-2 py-16 text-xs text-muted-foreground">
                <Spinner size="sm" />
                <span>{t("healthAudit.scanningLabel")}</span>
              </div>
            ) : scanResult ? (
              <>
                <div className="grid grid-cols-3 gap-2">
                  {WORKSPACE_HEALTH_ISSUE_KINDS.map((issueKind) => (
                    <div
                      className="rounded-lg border border-border/75 bg-muted/25 px-3 py-2"
                      key={issueKind}
                    >
                      <div className="text-[11px] text-muted-foreground">
                        {t(HEALTH_FINDING_KIND_META[issueKind].labelKey)}
                      </div>
                      <div className="mt-0.5 font-mono text-base font-semibold tabular-nums text-foreground">
                        {scanResult.counts[issueKind]}
                      </div>
                    </div>
                  ))}
                </div>

                <p className="text-[11px] text-muted-foreground">
                  {t("healthAudit.scannedSummary", {
                    count: scanResult.scannedDocumentCount,
                  })}
                </p>

                {scanResult.findings.length === 0 ? (
                  <Empty
                    className="rounded-xl border border-dashed py-12"
                    data-testid="health-audit-clean-empty"
                  >
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <CheckCircleIcon className="text-success-text" />
                      </EmptyMedia>
                      <EmptyTitle>{t("healthAudit.allCleanTitle")}</EmptyTitle>
                      <EmptyDescription>{t("healthAudit.allCleanDesc")}</EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                ) : (
                  <div className="flex flex-col gap-2.5" data-testid="health-audit-findings-list">
                    {scanResult.findings.map((finding) => {
                      const kindMeta = HEALTH_FINDING_KIND_META[finding.kind];
                      return (
                        <div
                          className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3"
                          data-testid={`health-finding-${finding.kind}`}
                          key={finding.id}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Badge size="sm" variant={kindMeta.badgeVariant}>
                                  {t(kindMeta.labelKey)}
                                </Badge>
                                <span className="truncate text-xs font-semibold text-foreground">
                                  {finding.title}
                                </span>
                              </div>
                              <p className="mt-1 text-[11px] text-muted-foreground">
                                {finding.summary}
                              </p>
                            </div>
                            <Button
                              data-testid={`health-apply-${finding.kind}`}
                              disabled={applyingFindingId !== null}
                              loading={applyingFindingId === finding.id}
                              onClick={() => applyFinding(finding)}
                              size="xs"
                              type="button"
                              variant="outline"
                            >
                              {finding.suggestedAction === "archive_stale" ? (
                                <ArchiveIcon className="size-3" />
                              ) : (
                                <SparklesIcon className="size-3" />
                              )}
                              <span>{t(HEALTH_ACTION_LABEL_KEYS[finding.suggestedAction])}</span>
                            </Button>
                          </div>

                          <ul className="flex flex-col gap-1 border-t border-border/60 pt-2">
                            {finding.documents.slice(0, 6).map((doc) => (
                              <li
                                className="flex items-center justify-between gap-2 text-[11px]"
                                key={doc.id}
                              >
                                <button
                                  className="min-w-0 truncate text-left text-foreground hover:text-primary hover:underline"
                                  onClick={() => {
                                    onOpenDocument?.(doc.id);
                                    onOpenChange(false);
                                  }}
                                  type="button"
                                >
                                  {doc.title}
                                </button>
                                {doc.detail && (
                                  <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                                    {doc.detail}
                                  </span>
                                )}
                              </li>
                            ))}
                            {finding.documents.length > 6 && (
                              <li className="text-[10px] text-muted-foreground">
                                {t("healthAudit.moreDocsCount", {
                                  count: finding.documents.length - 6,
                                })}
                              </li>
                            )}
                          </ul>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            ) : null}
          </div>
        </ScrollArea>
      </DrawerPopup>
    </Drawer>
  );
}

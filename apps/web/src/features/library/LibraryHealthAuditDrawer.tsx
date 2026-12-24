import {
  WORKSPACE_HEALTH_ACTIONS,
  WORKSPACE_HEALTH_ISSUE_KINDS,
  type DocumentId,
  type SpaceId,
  type WorkspaceHealthFinding,
  type WorkspaceHealthScanResult,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Card,
  ConfirmActionDialog,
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
import {
  ArchiveIcon,
  CheckCircleIcon,
  CloseIcon,
  RefreshIcon,
  ShieldCheckIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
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

function HealthAuditFindingCard({
  finding,
  applyingFindingId,
  onApply,
  onOpenDocument,
  onClose,
}: {
  readonly finding: WorkspaceHealthFinding;
  readonly applyingFindingId: string | null;
  readonly onApply: (finding: WorkspaceHealthFinding) => void;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
  readonly onClose: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const kindMeta = HEALTH_FINDING_KIND_META[finding.kind];

  return (
    <Card
      className="gap-2 p-3"
      data-testid={`health-finding-${finding.kind}`}
      surface="embedded"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge size="sm" variant={kindMeta.badgeVariant}>
              {t(kindMeta.labelKey)}
            </Badge>
            <span className="truncate text-xs font-semibold text-foreground">{finding.title}</span>
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground">{finding.summary}</p>
        </div>
        <Button
          data-testid={`health-apply-${finding.kind}`}
          disabled={applyingFindingId !== null}
          loading={applyingFindingId === finding.id}
          onClick={() => onApply(finding)}
          size="xs"
          type="button"
          variant="outline"
        >
          {finding.suggestedAction === WORKSPACE_HEALTH_ACTIONS.byKey.ArchiveStale ? (
            <ArchiveIcon className="size-3" />
          ) : (
            <SparklesIcon className="size-3" />
          )}
          <span>{t(HEALTH_ACTION_LABEL_KEYS[finding.suggestedAction])}</span>
        </Button>
      </div>

      <ul className="flex flex-col gap-1 border-t border-border/60 pt-2">
        {finding.documents.slice(0, 6).map((doc) => (
          <li className="flex items-center justify-between gap-2 text-[11px]" key={doc.id}>
            <button
              className="min-w-0 cursor-pointer truncate rounded-sm text-left text-foreground hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
              onClick={() => {
                onOpenDocument?.(doc.id);
                onClose();
              }}
              type="button"
            >
              {doc.title}
            </button>
            {doc.detail && (
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                {doc.detail}
              </span>
            )}
          </li>
        ))}
        {finding.documents.length > 6 && (
          <li className="text-[11px] text-muted-foreground">
            {t("healthAudit.moreDocsCount", { count: finding.documents.length - 6 })}
          </li>
        )}
      </ul>
    </Card>
  );
}

function HealthAuditScanContent({
  scanResult,
  isScanning,
  applyingFindingId,
  onApplyFinding,
  onOpenDocument,
  onClose,
}: {
  readonly scanResult: WorkspaceHealthScanResult | null;
  readonly isScanning: boolean;
  readonly applyingFindingId: string | null;
  readonly onApplyFinding: (finding: WorkspaceHealthFinding) => void;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
  readonly onClose: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();

  if (isScanning && !scanResult) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-16 text-xs text-muted-foreground">
        <Spinner size="sm" />
        <span>{t("healthAudit.scanningLabel")}</span>
      </div>
    );
  }
  if (!scanResult) return null;

  return (
    <>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {WORKSPACE_HEALTH_ISSUE_KINDS.values.map((issueKind) => (
          <Card
            className="gap-0.5 px-3 py-2"
            key={issueKind}
            surface="embedded"
          >
            <div className="text-[11px] text-muted-foreground">
              {t(HEALTH_FINDING_KIND_META[issueKind].labelKey)}
            </div>
            <div className="font-mono text-base font-semibold tabular-nums text-foreground">
              {scanResult.counts[issueKind]}
            </div>
          </Card>
        ))}
      </div>

      <p className="text-[11px] text-muted-foreground">
        {t("healthAudit.scannedSummary", { count: scanResult.scannedDocumentCount })}
      </p>

      {scanResult.scannedDocumentCount === 0 ? (
        <Empty
          className="py-12"
          data-testid="health-audit-no-data-empty"
          surface="dashed"
        >
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ShieldCheckIcon className="text-muted-foreground" />
            </EmptyMedia>
            <EmptyTitle>{t("entities.healthAuditNoDataTitle")}</EmptyTitle>
            <EmptyDescription>{t("entities.healthAuditNoDataDesc")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : scanResult.findings.length === 0 ? (
        <Empty
          className="py-12"
          data-testid="health-audit-clean-empty"
          surface="dashed"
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
          {scanResult.findings.map((finding) => (
            <HealthAuditFindingCard
              applyingFindingId={applyingFindingId}
              finding={finding}
              key={finding.id}
              onApply={onApplyFinding}
              onClose={onClose}
              onOpenDocument={onOpenDocument}
            />
          ))}
        </div>
      )}
    </>
  );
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
  const [pendingFinding, setPendingFinding] = useState<WorkspaceHealthFinding | null>(null);

  return (
    <Drawer onOpenChange={onOpenChange} open={open} position="right">
      <DrawerPopup
        className="flex w-[92vw] max-w-lg flex-col overflow-hidden p-0"
        data-testid="library-health-audit-drawer"
        variant="straight"
      >
        <DrawerHeader bordered className="flex-row items-center justify-between gap-2">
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
          <div className="flex shrink-0 items-center gap-1">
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
            <Button
              aria-label={t("common.close")}
              data-testid="health-audit-close-btn"
              onClick={() => onOpenChange(false)}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <CloseIcon className="size-3.5" />
            </Button>
          </div>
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

        <ScrollArea className="min-h-0 flex-1" lockAxis="x">
          <div className="flex flex-col gap-3 p-4">
            <HealthAuditScanContent
              applyingFindingId={applyingFindingId}
              isScanning={isScanning}
              onApplyFinding={(finding) => setPendingFinding(finding)}
              onClose={() => onOpenChange(false)}
              onOpenDocument={onOpenDocument}
              scanResult={scanResult}
            />
          </div>
        </ScrollArea>
      </DrawerPopup>
      <ConfirmActionDialog
        confirmLabel={
          pendingFinding
            ? t(HEALTH_ACTION_LABEL_KEYS[pendingFinding.suggestedAction])
            : t("common.confirm")
        }
        description={
          pendingFinding
            ? t("entities.healthAuditApplyConfirmDesc", {
                count: pendingFinding.documents.length,
              })
            : ""
        }
        onConfirm={() => {
          if (!pendingFinding) return;
          const target = pendingFinding;
          setPendingFinding(null);
          applyFinding(target);
        }}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingFinding(null);
        }}
        open={pendingFinding !== null}
        pending={applyingFindingId !== null}
        testId="health-audit-apply-confirm"
        title={
          pendingFinding
            ? `${t("entities.healthAuditApplyConfirmTitle")} · ${pendingFinding.title}`
            : t("entities.healthAuditApplyConfirmTitle")
        }
      />
    </Drawer>
  );
}

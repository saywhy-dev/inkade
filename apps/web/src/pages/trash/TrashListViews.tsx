import type { DocumentId, DocumentSummary, Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  DocumentKindIcon,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  HoldConfirmButton,
  Skeleton,
  SpaceIcon,
  TagPill,
} from "@inkade/ui";
import { AlertTriangleIcon, LockIcon, RotateCcwIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { formatTimestamp } from "../../features/shell/dates.ts";

export function TrashLoadingList(): React.ReactElement {
  return (
    <div aria-busy="true" className="flex flex-col gap-3">
      {["w-52", "w-44", "w-60"].map((titleW, idx) => (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-3.5"
          key={idx}
        >
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Skeleton className="size-4 shrink-0 rounded-sm" />
              <Skeleton className={`h-4.5 max-w-full ${titleW}`} />
              <Skeleton className="h-5 w-12 rounded-full" />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Skeleton className="h-5 w-20 rounded-md" />
              <Skeleton className="h-4 w-14 rounded-full" />
              <Skeleton className="h-3.5 w-32" />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Skeleton className="h-7 w-16 rounded-md" />
            <Skeleton className="h-7 w-20 rounded-md" />
          </div>
        </div>
      ))}
    </div>
  );
}

export interface TrashDocumentRowProps {
  readonly doc: DocumentSummary;
  readonly space: Space | undefined;
  readonly kindLabel: string;
  readonly isReadOnly: boolean;
  readonly canHardDelete: boolean;
  readonly isRestoring: boolean;
  readonly isDeleting: boolean;
  readonly onRestore: (docId: DocumentId) => void;
  readonly onHardDelete: (docId: DocumentId) => void;
}

export function TrashDocumentRow({
  doc,
  space,
  kindLabel,
  isReadOnly,
  canHardDelete,
  isRestoring,
  isDeleting,
  onRestore,
  onHardDelete,
}: TrashDocumentRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-3.5 py-2.5 text-card-foreground transition-colors duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:border-foreground/20">
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <DocumentKindIcon kind={doc.kind} />
          <span className="truncate font-semibold">{doc.title}</span>
          <Badge size="sm" variant="outline">{kindLabel}</Badge>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {space && (
            <span className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs text-muted-foreground">
              <SpaceIcon color={space.color} icon={space.icon} size="xs" />
              <span>{space.name}</span>
            </span>
          )}
          {doc.tags.slice(0, 3).map((tag) => (
            <TagPill key={tag} size="sm" tag={tag} />
          ))}
          {doc.trashedAt && (
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              {t("trash.trashedAt", {
                time: formatTimestamp(doc.trashedAt, { variant: "local-seconds" }),
              })}
            </span>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2">
        {!isReadOnly ? (
          <Button
            className="active:scale-[0.985] transition-[transform,colors] duration-[var(--duration-micro)] ease-[var(--ease-smooth-out)]"
            disabled={isDeleting}
            loading={isRestoring}
            onClick={() => onRestore(doc.id)}
            size="xs"
            variant="outline"
          >
            <RotateCcwIcon />
            {t("common.restore")}
          </Button>
        ) : null}
        {!isReadOnly && canHardDelete ? (
          <HoldConfirmButton
            disabled={isDeleting || isRestoring}
            holdDurationMs={1200}
            holdingLabel={t("common.keepHolding")}
            onConfirm={() => onHardDelete(doc.id)}
            size="sm"
          >
            <TrashIcon className="size-3.5" />
            <span>{t("trash.hardDelete")}</span>
          </HoldConfirmButton>
        ) : (
          <Badge size="sm" variant="outline">
            <LockIcon className="size-3" />
            <span>{t("agentControl.scopeNoHardDelete")}</span>
          </Badge>
        )}
      </div>
    </div>
  );
}

export function TrashErrorEmptyState({
  onRetry,
}: {
  readonly onRetry: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Empty
      className="rounded-xl border border-destructive/30 py-14"
      data-testid="trash-error-state"
      role="alert"
    >
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <AlertTriangleIcon className="text-destructive-text" />
        </EmptyMedia>
        <EmptyTitle>{t("document.loadFailedTitle")}</EmptyTitle>
        <EmptyDescription>{t("document.loadFailedDesc")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={onRetry} size="sm" variant="outline">
          {t("common.retry")}
        </Button>
      </EmptyContent>
    </Empty>
  );
}

export function TrashEmptyState(): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Empty className="rounded-xl border border-dashed py-14">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <TrashIcon />
        </EmptyMedia>
        <EmptyTitle>{t("trash.emptyTitle")}</EmptyTitle>
        <EmptyDescription>{t("trash.emptyDesc")}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

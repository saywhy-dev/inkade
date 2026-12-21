"use client";

import type {
  DocumentId,
  Space,
  ViewQueryRequestInput,
  ViewQueryResponse,
} from "@inkade/core";
import { OBJECT_DEFAULT_LAYOUTS, postMobileCanvasBridgeMessage } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import type { SortingState } from "@tanstack/react-table";
import {
  AlertTriangleIcon,
  DatabaseIcon,
  Grid2x2Icon,
  KanbanIcon,
  MaximizeIcon,
  TableIcon,
} from "@inkade/ui/icons";
import {
  Badge,
  Button,
  cn,
  InlineCallout,
  ScrollArea,
  SegmentedControl,
  SegmentedControlItem,
  Skeleton,
} from "@inkade/ui";
import type React from "react";
import { useMemo, useState } from "react";
import {
  INKADE_VIEW_STAGE_MAX_HEIGHT_CLASS,
  resolveInkadeViewSkeletonGeometry,
} from "../block-geometry.ts";
import type { EditorWorkspaceDocSummary } from "../editor-surface-context.tsx";
import { TechnicalErrorDetails } from "../UserFacingErrorNotice.tsx";
import { InkadeViewBoard } from "./InkadeViewBoard.tsx";
import { InkadeViewCards } from "./InkadeViewCards.tsx";
import { InkadeViewTable } from "./InkadeViewTable.tsx";
import { useInkadeViewQuery } from "./useInkadeViewQuery.ts";
import { buildViewBoardGroups } from "./view-block-viewmodel.tsx";

export type { EditorWorkspaceDocSummary };

export interface InkadeViewBlockProps {
  readonly rawYaml: string;
  readonly workspaceDocs?: readonly EditorWorkspaceDocSummary[] | undefined;
  readonly spaces?: readonly Pick<Space, "id" | "name" | "color" | "icon">[] | undefined;
  readonly onQueryInkadeView?: ((spec: ViewQueryRequestInput) => Promise<ViewQueryResponse>) | undefined;
  readonly embeddedSnapshot?: ViewQueryResponse | undefined;
  readonly onOpenDocument?: ((docId: DocumentId, publicShareToken?: string | null) => void) | undefined;
  readonly onOpenWikilink?: ((target: string, event?: React.MouseEvent) => void) | undefined;
  readonly onExpandView?:
    | ((context: {
        readonly spaceId?: string | undefined;
        readonly query?: string | undefined;
      }) => void)
    | undefined;
  readonly className?: string | undefined;
  readonly headerExtra?: React.ReactNode;
}

const EMPTY_WORKSPACE_DOCS: readonly EditorWorkspaceDocSummary[] = [];
const EMPTY_SPACES: readonly Pick<Space, "id" | "name" | "color" | "icon">[] = [];

function InkadeViewLoadingSkeleton({
  limit,
  label,
}: {
  readonly limit?: number | undefined;
  readonly label: string;
}): React.ReactElement {
  const { heightClass, rowCount } = resolveInkadeViewSkeletonGeometry(limit);
  return (
    <div
      aria-busy="true"
      aria-label={label}
      className={cn("flex flex-col overflow-hidden", heightClass)}
      data-testid="inkade-view-loading-skeleton"
    >
      <div className="flex shrink-0 items-center gap-3 border-b border-border/70 bg-muted/25 px-3 py-2.5">
        <Skeleton className="h-3.5 w-32 rounded-sm" />
        <Skeleton className="h-3.5 w-20 rounded-sm" />
        <Skeleton className="h-3.5 w-24 rounded-sm" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col divide-y divide-border/50 px-3">
        {Array.from({ length: rowCount }, (_, idx) => (
          <div className="flex flex-1 items-center gap-3 py-2" key={idx}>
            <Skeleton className="h-3.5 w-2/5 max-w-[14rem] rounded-sm" />
            <Skeleton className="h-4 w-16 rounded-full" />
            <Skeleton className="ml-auto h-3.5 w-20 rounded-sm" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function InkadeViewBlock({
  rawYaml,
  workspaceDocs = EMPTY_WORKSPACE_DOCS,
  spaces = EMPTY_SPACES,
  onQueryInkadeView,
  embeddedSnapshot,
  onOpenDocument,
  onOpenWikilink,
  onExpandView,
  className,
  headerExtra,
}: InkadeViewBlockProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [sorting, setSorting] = useState<SortingState>([]);

  const {
    parsed,
    displayMode,
    setDisplayMode,
    effectiveResponse,
    loading,
    queryError,
    queryErrorDetail,
    spaceById,
    schemaByKey,
    columnKeys,
    handleOpenDocItem,
  } = useInkadeViewQuery({
    rawYaml,
    workspaceDocs,
    spaces,
    onQueryInkadeView,
    embeddedSnapshot,
    onOpenDocument,
    onOpenWikilink,
    t,
  });

  const boardGroups = useMemo(
    () =>
      buildViewBoardGroups({
        documents: effectiveResponse.documents,
        schemaFields: effectiveResponse.schemaFields,
        schemaByKey,
        spaceById,
        configuredGroupBy: parsed.ok ? parsed.spec.groupBy : undefined,
        t,
      }),
    [effectiveResponse.documents, effectiveResponse.schemaFields, parsed, schemaByKey, spaceById, t],
  );

  if (!parsed.ok) {
    return (
      <InlineCallout
        actions={headerExtra}
        className={cn("not-typeset my-3 flex-wrap items-start justify-between rounded-xl p-3", className)}
        icon={<AlertTriangleIcon className="mt-0.5" />}
        role="alert"
        testId="inkade-view-invalid"
        title={t("editor.inkadeViewInvalidYaml")}
        tone="danger"
      >
        <p className="mt-0.5 text-xs">{t("editor.inkadeViewInvalidYamlDesc")}</p>
        <TechnicalErrorDetails detail={parsed.error} />
      </InlineCallout>
    );
  }

  const cardFields = effectiveResponse.schemaFields.filter((f) => f.showInCard).slice(0, 3);
  const isMobileCanvas =
    typeof document !== "undefined" && document.documentElement.dataset.mobileEditor === "true";

  const handleExpandView = (): void => {
    const spaceId = parsed.spec.spaceId;
    const query = parsed.spec.query;
    if (onExpandView) {
      onExpandView({ spaceId, query });
      return;
    }
    if (!isMobileCanvas) return;
    // Single trusted canvas transport shared with the mobile-editor bridge hooks, so embedded
    // blocks never reach into `window.ReactNativeWebView` behind the Bridge v2 session token.
    postMobileCanvasBridgeMessage({
      kind: "open_library_view",
      ...(spaceId ? { spaceId } : {}),
      ...(query ? { query } : {}),
    });
  };

  const renderStageBody = (): React.ReactNode => {
    if (queryError) {
      return (
        <div className="p-3">
          <InlineCallout icon={<AlertTriangleIcon className="mt-0.5" />} role="alert" tone="danger">
            <p>{queryError}</p>
            <TechnicalErrorDetails detail={queryErrorDetail} />
          </InlineCallout>
        </div>
      );
    }
    if (effectiveResponse.documents.length === 0) {
      if (loading) {
        return (
          <InkadeViewLoadingSkeleton
            label={t("inkadeView.loading")}
            limit={parsed.spec.limit}
          />
        );
      }
      return (
        <div className="px-4 py-6 text-center text-xs text-muted-foreground">
          {t("inkadeView.empty")}
        </div>
      );
    }
    const content =
      displayMode === OBJECT_DEFAULT_LAYOUTS.byKey.Table ? (
        <InkadeViewTable
          columnKeys={columnKeys}
          documents={effectiveResponse.documents}
          numericAggregates={effectiveResponse.numericAggregates}
          onOpenDocItem={handleOpenDocItem}
          onSortingChange={setSorting}
          schemaByKey={schemaByKey}
          sorting={sorting}
        />
      ) : displayMode === OBJECT_DEFAULT_LAYOUTS.byKey.Cards ? (
        <InkadeViewCards
          cardFields={cardFields}
          documents={effectiveResponse.documents}
          onOpenDocItem={handleOpenDocItem}
          spaceById={spaceById}
        />
      ) : (
        <InkadeViewBoard groups={boardGroups} onOpenDocItem={handleOpenDocItem} />
      );
    return (
      <ScrollArea
        className={INKADE_VIEW_STAGE_MAX_HEIGHT_CLASS}
        scrollbarGutter="auto"
        viewportClassName={INKADE_VIEW_STAGE_MAX_HEIGHT_CLASS}
      >
        {content}
      </ScrollArea>
    );
  };

  return (
    <div
      className={cn(
        "not-typeset my-3 overflow-hidden rounded-xl border border-border bg-card/90 shadow-[var(--shadow-card)]",
        className,
      )}
      data-testid="inkade-view-block"
      data-view-loading={loading ? "true" : "false"}
      data-view-mode={displayMode}
    >
      <div
        aria-busy={loading ? "true" : undefined}
        className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/35 px-3 py-2"
      >
        <div className="flex min-w-0 items-center gap-2">
          <DatabaseIcon className="size-3.5 shrink-0 text-primary" />
          <span className="text-xs font-semibold text-foreground">{t("editor.inkadeViewTitle")}</span>
          <Badge size="sm" variant="secondary">
            {t("inkadeView.totalMatched", { count: effectiveResponse.totalCount })}
          </Badge>
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5 shrink-0 rounded-full bg-primary/70 transition-opacity duration-[var(--duration-quick)]",
              loading ? "opacity-100" : "opacity-0",
            )}
          />
          {embeddedSnapshot && (
            <span className="hidden text-[11px] text-muted-foreground sm:inline">
              {t("inkadeView.privateHiddenHint")}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <SegmentedControl size="sm">
            <SegmentedControlItem
              onClick={() => setDisplayMode("table")}
              pressed={displayMode === OBJECT_DEFAULT_LAYOUTS.byKey.Table}
            >
              <TableIcon className="size-3" />
              <span>{t("inkadeView.modeTable")}</span>
            </SegmentedControlItem>
            <SegmentedControlItem
              onClick={() => setDisplayMode("cards")}
              pressed={displayMode === OBJECT_DEFAULT_LAYOUTS.byKey.Cards}
            >
              <Grid2x2Icon className="size-3" />
              <span>{t("inkadeView.modeCards")}</span>
            </SegmentedControlItem>
            <SegmentedControlItem
              onClick={() => setDisplayMode("board")}
              pressed={displayMode === OBJECT_DEFAULT_LAYOUTS.byKey.Board}
            >
              <KanbanIcon className="size-3" />
              <span>{t("inkadeView.modeBoard")}</span>
            </SegmentedControlItem>
          </SegmentedControl>
          {(onExpandView || isMobileCanvas) && (
            <Button
              aria-label={t("editor.expandFullView")}
              data-testid="inkade-view-expand-btn"
              onClick={handleExpandView}
              size="icon-xs"
              title={t("editor.expandFullView")}
              type="button"
              variant="ghost"
            >
              <MaximizeIcon className="size-3.5" />
            </Button>
          )}
          {headerExtra}
        </div>
      </div>

      {renderStageBody()}

      {displayMode !== OBJECT_DEFAULT_LAYOUTS.byKey.Table && effectiveResponse.numericAggregates.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border/70 bg-muted/25 px-3 py-1.5 text-[11px] text-muted-foreground">
          {effectiveResponse.numericAggregates.map((agg) => (
            <span className="font-mono tabular-nums" key={agg.field}>
              {t("inkadeView.numericAggPrefix", {
                field: schemaByKey.get(agg.field)?.label ?? agg.field,
                sum: agg.sum,
              })}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

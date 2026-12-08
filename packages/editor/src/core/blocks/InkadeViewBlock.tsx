"use client";

import type {
  DocumentId,
  MobileCanvasToHostMessageInput,
  Space,
  ViewQueryRequestInput,
  ViewQueryResponse,
} from "@inkade/core";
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
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import type React from "react";
import { useMemo, useState } from "react";
import type { EditorWorkspaceDocSummary } from "../editor-surface-context.tsx";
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
      <div
        className={cn(
          "not-typeset my-3 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive-text",
          className,
        )}
        data-testid="inkade-view-invalid"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-medium">
            <AlertTriangleIcon className="size-3.5 shrink-0" />
            <span>{t("editor.inkadeViewInvalidYaml")}</span>
          </div>
          {headerExtra}
        </div>
        <p className="mt-1 font-mono text-[11px] opacity-85">{parsed.error}</p>
      </div>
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
    if (!isMobileCanvas || typeof window === "undefined") return;
    const message: MobileCanvasToHostMessageInput = {
      kind: "open_library_view",
      ...(spaceId ? { spaceId } : {}),
      ...(query ? { query } : {}),
    };
    const rnWebView = (
      window as Window & {
        readonly ReactNativeWebView?: { readonly postMessage?: (raw: string) => void };
      }
    ).ReactNativeWebView;
    rnWebView?.postMessage?.(JSON.stringify(message));
  };

  const renderStageBody = (): React.ReactNode => {
    if (loading) {
      return (
        <div className="px-4 py-6 text-center text-xs text-muted-foreground">
          {t("inkadeView.loading")}
        </div>
      );
    }
    if (queryError) {
      return <div className="px-4 py-4 text-xs text-destructive-text">{queryError}</div>;
    }
    if (effectiveResponse.documents.length === 0) {
      return (
        <div className="px-4 py-6 text-center text-xs text-muted-foreground">
          {t("inkadeView.empty")}
        </div>
      );
    }
    if (displayMode === "table") {
      return (
        <InkadeViewTable
          columnKeys={columnKeys}
          documents={effectiveResponse.documents}
          numericAggregates={effectiveResponse.numericAggregates}
          onOpenDocItem={handleOpenDocItem}
          onSortingChange={setSorting}
          schemaByKey={schemaByKey}
          sorting={sorting}
        />
      );
    }
    if (displayMode === "cards") {
      return (
        <InkadeViewCards
          cardFields={cardFields}
          documents={effectiveResponse.documents}
          onOpenDocItem={handleOpenDocItem}
          spaceById={spaceById}
        />
      );
    }
    return <InkadeViewBoard groups={boardGroups} onOpenDocItem={handleOpenDocItem} />;
  };

  return (
    <div
      className={cn(
        "not-typeset my-3 overflow-hidden rounded-xl border border-border bg-card/90 shadow-[var(--shadow-card)]",
        className,
      )}
      data-testid="inkade-view-block"
      data-view-mode={displayMode}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/35 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <DatabaseIcon className="size-3.5 shrink-0 text-primary" />
          <span className="text-xs font-semibold text-foreground">{t("editor.inkadeViewTitle")}</span>
          <Badge size="sm" variant="secondary">
            {t("inkadeView.totalMatched", { count: effectiveResponse.totalCount })}
          </Badge>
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
              pressed={displayMode === "table"}
            >
              <TableIcon className="size-3" />
              <span>{t("inkadeView.modeTable")}</span>
            </SegmentedControlItem>
            <SegmentedControlItem
              onClick={() => setDisplayMode("cards")}
              pressed={displayMode === "cards"}
            >
              <Grid2x2Icon className="size-3" />
              <span>{t("inkadeView.modeCards")}</span>
            </SegmentedControlItem>
            <SegmentedControlItem
              onClick={() => setDisplayMode("board")}
              pressed={displayMode === "board"}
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

      {displayMode !== "table" && effectiveResponse.numericAggregates.length > 0 && (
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

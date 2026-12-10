import type { DocumentId, DocumentKind } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeDocument } from "@inkade/sdk/react";
import { FloatingBulkActionBar } from "@inkade/ui";
import { FileTextIcon, HashtagIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useRef, useState } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { resolveWidthContainerClass } from "../shell/geometry.ts";
import { SpaceSchemaDialog } from "../shell/SpaceSchemaEditor.tsx";
import {
  type ActiveFilterRule,
  type FilterDimensionDefinition,
  UnifiedFilterChipsBar,
  UnifiedFilterTrigger,
} from "../shell/UnifiedFilterBuilder.tsx";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { LibrarySplitMasterDetail } from "./components/LibrarySplitMasterDetail.tsx";
import { LibraryStudioContentPane } from "./components/LibraryStudioContentPane.tsx";
import { LibraryStudioPreviewShell } from "./components/LibraryStudioPreviewShell.tsx";
import { LibraryToolbarHeader } from "./components/LibraryToolbarHeader.tsx";
import {
  useSaveContextPackMutation,
  useUploadLibraryPdfMutation,
} from "./hooks/useLibraryExtrasMutations.ts";
import { LibraryBulkActionBar } from "./LibraryBulkActionBar.tsx";
import { LibraryHealthAuditDrawer } from "./LibraryHealthAuditDrawer.tsx";
import { LibraryHighlightsMode } from "./LibraryHighlightsMode.tsx";
import { LibraryListMode } from "./LibraryListMode.tsx";
import type { DocumentListViewProps, LibraryViewUrlState } from "./types.ts";
import { useLibraryWorkspace, type LibraryWorkspaceState } from "./useLibraryWorkspace.ts";

export type { DocumentListViewProps, LibraryViewUrlState };

function LibraryBulkBarOverlay({
  state,
  savePackPending,
  onSaveContextPack,
}: {
  readonly state: LibraryWorkspaceState;
  readonly savePackPending: boolean;
  readonly onSaveContextPack: () => void;
}): React.ReactElement | null {
  const {
    t,
    isReadOnly,
    selectedDocs,
    setSelectedDocIds,
    activeSpaces,
    bulkTagDraft,
    setBulkTagDraft,
    bulkTagPopoverOpen,
    setBulkTagPopoverOpen,
    bulkMoveSpaceMutation,
    bulkAddTagMutation,
    bulkPinMutation,
    bulkTrashMutation,
  } = state;

  if (isReadOnly || selectedDocs.length === 0) return null;
  const shouldPinSelected = selectedDocs.some((d) => !d.pinned);

  return (
    <FloatingBulkActionBar
      clearLabel={t("library.clearSelection")}
      onClear={() => setSelectedDocIds(new Set())}
      selectedLabel={t("library.selectedCount", { count: selectedDocs.length })}
      testId="library-bulk-bar"
    >
      <LibraryBulkActionBar
        activeSpaces={activeSpaces}
        bulkTagDraft={bulkTagDraft}
        bulkTagPopoverOpen={bulkTagPopoverOpen}
        movePending={bulkMoveSpaceMutation.isPending}
        onBulkAddTag={(tag) => bulkAddTagMutation.mutate(tag)}
        onBulkAsk={() =>
          useWorkspaceShellStore.getState().openAskWithScope({
            contextMode: "documents",
            selectedDocIds: selectedDocs.map((d) => d.id),
            strictGrounded: true,
          })
        }
        onBulkMoveSpace={(targetSpaceId) => bulkMoveSpaceMutation.mutate(targetSpaceId)}
        onBulkPin={(nextPinned) => bulkPinMutation.mutate(nextPinned)}
        onBulkSaveContextPack={onSaveContextPack}
        onBulkTagDraftChange={setBulkTagDraft}
        onBulkTagPopoverOpenChange={setBulkTagPopoverOpen}
        onBulkTrash={() => bulkTrashMutation.mutate()}
        pinPending={bulkPinMutation.isPending}
        savePackPending={savePackPending}
        selectedCount={selectedDocs.length}
        shouldPin={shouldPinSelected}
        tagPending={bulkAddTagMutation.isPending}
        trashPending={bulkTrashMutation.isPending}
      />
    </FloatingBulkActionBar>
  );
}

function LibraryMainSurface({
  surfaceTab,
  state,
  explicitDocParam,
  scrollToDocIdRef,
  studioScrollRef,
  onOpenSchemaDialog,
}: {
  readonly surfaceTab: "documents" | "highlights";
  readonly state: LibraryWorkspaceState;
  readonly explicitDocParam: boolean;
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
  readonly studioScrollRef: React.RefObject<HTMLDivElement | null>;
  readonly onOpenSchemaDialog: () => void;
}): React.ReactElement {
  if (surfaceTab === "highlights") {
    return (
      <LibraryHighlightsMode
        activeSpaceId={state.activeSpace?.id}
        isReadOnly={state.isReadOnly}
        onOpenDocument={(docId, opts) =>
          state.navigation.openDocument(
            docId,
            opts?.highlightId ? { highlight: opts.highlightId } : undefined,
          )
        }
        spaces={state.spaces}
        tagFilter={state.tagFilter}
      />
    );
  }
  if (state.viewMode !== "list") {
    return (
      <LibraryStudioContentPane
        onOpenSchemaDialog={onOpenSchemaDialog}
        scrollToDocIdRef={scrollToDocIdRef}
        state={state}
        studioScrollRef={studioScrollRef}
      />
    );
  }
  if (!state.displayOptions.showSplitPreview && !explicitDocParam) {
    return (
      <div
        className={`flex min-h-0 flex-1 flex-col overflow-hidden ${resolveWidthContainerClass({
          kind: "single-column",
          canvasWidth: state.canvasWidth,
        })}`}
        data-testid="library-full-width-list"
      >
        <LibraryListMode scrollToDocIdRef={scrollToDocIdRef} state={state} />
      </div>
    );
  }
  return <LibrarySplitMasterDetail scrollToDocIdRef={scrollToDocIdRef} state={state} />;
}

function LibraryWorkspaceDialogs({
  state,
  schemaDialogOpen,
  setSchemaDialogOpen,
  healthAuditOpen,
  setHealthAuditOpen,
}: {
  readonly state: LibraryWorkspaceState;
  readonly schemaDialogOpen: boolean;
  readonly setSchemaDialogOpen: (open: boolean) => void;
  readonly healthAuditOpen: boolean;
  readonly setHealthAuditOpen: (open: boolean) => void;
}): React.ReactElement {
  const { activeSpace, isReadOnly, navigation } = state;
  return (
    <>
      {activeSpace && (
        <SpaceSchemaDialog
          onOpenChange={setSchemaDialogOpen}
          open={schemaDialogOpen}
          readOnly={isReadOnly}
          spaceId={activeSpace.id}
          spaceName={activeSpace.name}
        />
      )}
      {!isReadOnly && (
        <LibraryHealthAuditDrawer
          onOpenChange={setHealthAuditOpen}
          onOpenDocument={(docId) => navigation.openDocument(docId)}
          open={healthAuditOpen}
          spaceId={activeSpace?.id}
          spaceName={activeSpace?.name}
        />
      )}
    </>
  );
}

function useLibraryUnifiedFilterModel(state: LibraryWorkspaceState) {
  const { t: tr } = useInkadeTranslation();

  const filterDimensions = useMemo<readonly FilterDimensionDefinition[]>(
    () => [
      {
        id: "kind",
        label: tr("library.kindFilterAria"),
        icon: <FileTextIcon className="size-3.5" />,
        multiple: false,
        allowExclude: false,
        options: [
          { value: "article", label: state.kindLabels.article },
          { value: "clip", label: state.kindLabels.clip },
          { value: "outline", label: state.kindLabels.outline },
        ],
      },
      {
        id: "tag",
        label: tr("common.contextTags"),
        icon: <HashtagIcon className="size-3.5" />,
        multiple: false,
        allowExclude: false,
        options: state.allWorkspaceTags.map((tag) => ({
          value: tag,
          label: `#${tag}`,
        })),
      },
    ],
    [state.allWorkspaceTags, state.kindLabels, tr],
  );

  const filterRules = useMemo<readonly ActiveFilterRule[]>(() => {
    const out: ActiveFilterRule[] = [];
    if (state.kindFilter !== "all") {
      out.push({ dimensionId: "kind", operator: "is", values: [state.kindFilter] });
    }
    if (state.tagFilter) {
      out.push({ dimensionId: "tag", operator: "is", values: [state.tagFilter] });
    }
    return out;
  }, [state.kindFilter, state.tagFilter]);

  const handleFilterRulesChange = (next: readonly ActiveFilterRule[]): void => {
    const byId = new Map(next.map((r) => [r.dimensionId, r.values[0] ?? null]));
    const nextKind = byId.get("kind");
    state.setKindFilter((nextKind as DocumentKind | null) ?? "all");
    state.setTagFilter(byId.get("tag") ?? null);
  };

  return { filterDimensions, filterRules, handleFilterRulesChange };
}

export function DocumentListView(props: DocumentListViewProps = {}): React.ReactElement {
  const scrollToDocIdRef = useRef<((docId: DocumentId) => void) | null>(null);
  const studioScrollRef = useRef<HTMLDivElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const [schemaDialogOpen, setSchemaDialogOpen] = useState(false);
  const [healthAuditOpen, setHealthAuditOpen] = useState(false);
  const [surfaceTab, setSurfaceTab] = useState<"documents" | "highlights">("documents");

  const state = useLibraryWorkspace({ ...props, scrollToDocIdRef });
  const { t, navigation, isReadOnly, viewMode, selectedDocId, setSelectedDocIds, studioDocId,
    handleCloseStudioDoc, spaces, allDocs, activeSpace, selectedDocs, handleViewModeChange } = state;
  const { filterDimensions, filterRules, handleFilterRulesChange } = useLibraryUnifiedFilterModel(state);

  const saveContextPackMutation = useSaveContextPackMutation(() => setSelectedDocIds(new Set()));
  const uploadPdfMutation = useUploadLibraryPdfMutation((docId) => navigation.openDocument(docId));
  const activeInspectorDocId =
    viewMode !== "list" ? (studioDocId ?? undefined) : (selectedDocId ?? undefined);
  const activeInspectorDoc = useInkadeDocument(activeInspectorDocId).data ?? null;

  if (viewMode !== "list" && studioDocId) {
    return (
      <LibraryStudioPreviewShell
        allDocs={allDocs}
        inspectorDocument={activeInspectorDoc}
        isReadOnly={isReadOnly}
        onCloseStudioDoc={handleCloseStudioDoc}
        onOpenFullPage={(docId) => navigation.openDocument(docId)}
        onViewModeChange={handleViewModeChange}
        spaces={spaces}
        studioDocId={studioDocId}
        viewMode={viewMode}
      />
    );
  }

  return (
    <WorkspaceLayout
      header={
        <LibraryToolbarHeader
          filterSlot={
            surfaceTab === "documents" ? (
              <UnifiedFilterTrigger
                compact
                dimensions={filterDimensions}
                onChangeRules={handleFilterRulesChange}
                rules={filterRules}
                testId="library-filter-trigger"
              />
            ) : undefined
          }
          onOpenHealthAudit={() => setHealthAuditOpen(true)}
          onOpenSchemaDialog={() => setSchemaDialogOpen(true)}
          onSurfaceTabChange={setSurfaceTab}
          onTriggerPdfUpload={() => pdfInputRef.current?.click()}
          state={state}
          surfaceTab={surfaceTab}
          uploadingPdf={uploadPdfMutation.isPending}
        />
      }
      paneManaged
      rightRail={{ inspectorDocument: activeInspectorDoc }}
    >
      <div className="flex h-full min-h-0 flex-col bg-background">
        {surfaceTab === "documents" ? (
          <UnifiedFilterChipsBar
            dimensions={filterDimensions}
            onChangeRules={handleFilterRulesChange}
            onClearAll={state.handleResetFilters}
            onSaveView={
              !isReadOnly
                ? () => useWorkspaceShellStore.getState().setSavedViewDialogOpen(true)
                : undefined
            }
            rules={filterRules}
            testId="library-active-filter-chips"
          />
        ) : null}
        {!isReadOnly && (
          <input
            accept=".pdf,application/pdf"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) uploadPdfMutation.mutate({ file, spaceId: activeSpace?.id });
            }}
            ref={pdfInputRef}
            type="file"
          />
        )}
        <LibraryMainSurface
          explicitDocParam={Boolean(props.urlState?.doc)}
          onOpenSchemaDialog={() => setSchemaDialogOpen(true)}
          scrollToDocIdRef={scrollToDocIdRef}
          state={state}
          studioScrollRef={studioScrollRef}
          surfaceTab={surfaceTab}
        />
        <LibraryWorkspaceDialogs
          healthAuditOpen={healthAuditOpen}
          schemaDialogOpen={schemaDialogOpen}
          setHealthAuditOpen={setHealthAuditOpen}
          setSchemaDialogOpen={setSchemaDialogOpen}
          state={state}
        />
        <LibraryBulkBarOverlay
          onSaveContextPack={() => {
            const packName = activeSpace
              ? `${activeSpace.name} (${selectedDocs.length})`
              : `${t("library.title")} (${selectedDocs.length})`;
            saveContextPackMutation.mutate({ name: packName, docIds: selectedDocs.map((d) => d.id) });
          }}
          savePackPending={saveContextPackMutation.isPending}
          state={state}
        />
      </div>
    </WorkspaceLayout>
  );
}

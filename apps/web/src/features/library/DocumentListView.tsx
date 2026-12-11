import type { DocumentId, SpaceId } from "@inkade/core";
import { useInkadeDocument } from "@inkade/sdk/react";
import { FloatingBulkActionBar } from "@inkade/ui";
import type React from "react";
import { useRef, useState } from "react";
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
import { useIsEmbeddedInSpaceHub } from "./space-hub-embed-context.ts";
import {
  useSaveContextPackMutation,
  useUploadLibraryPdfMutation,
} from "./hooks/useLibraryExtrasMutations.ts";
import { LibraryBulkActionBar } from "./LibraryBulkActionBar.tsx";
import { useLibraryFilterDimensions } from "./library-filter-dimensions.tsx";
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
            contextMode: "entities",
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
            opts?.commentId ? { comment: opts.commentId } : undefined,
          )
        }
        onOpenProject={(projectId) => state.navigation.openProject(projectId)}
        onOpenTasks={() => state.navigation.openTasks()}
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

function useLibraryUnifiedFilterModel(state: LibraryWorkspaceState): {
  readonly filterDimensions: readonly FilterDimensionDefinition[];
  readonly filterRules: readonly ActiveFilterRule[];
  readonly handleFilterRulesChange: (next: readonly ActiveFilterRule[]) => void;
} {
  const filterDimensions = useLibraryFilterDimensions(state);
  return {
    filterDimensions,
    filterRules: state.filterRules,
    handleFilterRulesChange: state.setFilterRules,
  };
}

function LibraryPdfFileInput({
  isReadOnly,
  pdfInputRef,
  activeSpaceId,
  onUploadPdf,
}: {
  readonly isReadOnly: boolean;
  readonly pdfInputRef: React.RefObject<HTMLInputElement | null>;
  readonly activeSpaceId: SpaceId | undefined;
  readonly onUploadPdf: (file: File, spaceId: SpaceId | undefined) => void;
}): React.ReactElement | null {
  if (isReadOnly) return null;
  return (
    <input
      accept=".pdf,application/pdf"
      className="hidden"
      onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (file) onUploadPdf(file, activeSpaceId);
      }}
      ref={pdfInputRef}
      type="file"
    />
  );
}

export function DocumentListView(props: DocumentListViewProps = {}): React.ReactElement {
  const scrollToDocIdRef = useRef<((docId: DocumentId) => void) | null>(null);
  const studioScrollRef = useRef<HTMLDivElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const [schemaDialogOpen, setSchemaDialogOpen] = useState(false);
  const [healthAuditOpen, setHealthAuditOpen] = useState(false);
  const [surfaceTab, setSurfaceTab] = useState<"documents" | "highlights">("documents");
  const isEmbeddedInSpaceHubContext = useIsEmbeddedInSpaceHub();
  const embeddedInSpaceHub = props.embeddedInSpaceHub ?? isEmbeddedInSpaceHubContext;

  const state = useLibraryWorkspace({ ...props, embeddedInSpaceHub, scrollToDocIdRef });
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
          embeddedInSpaceHub={embeddedInSpaceHub}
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
        <LibraryPdfFileInput
          activeSpaceId={activeSpace?.id}
          isReadOnly={isReadOnly}
          onUploadPdf={(file, spaceId) => uploadPdfMutation.mutate({ file, spaceId })}
          pdfInputRef={pdfInputRef}
        />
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

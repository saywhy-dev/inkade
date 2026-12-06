import type { DocumentId } from "@inkade/core";
import { useInkadeDocument } from "@inkade/sdk/react";
import { FloatingBulkActionBar } from "@inkade/ui";
import type React from "react";
import { useRef, useState } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { SpaceSchemaDialog } from "../shell/SpaceSchemaEditor.tsx";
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
import type { DocumentListViewProps, LibraryViewUrlState } from "./types.ts";
import { useLibraryWorkspace } from "./useLibraryWorkspace.ts";

export type { DocumentListViewProps, LibraryViewUrlState };

export function DocumentListView(props: DocumentListViewProps = {}): React.ReactElement {
  const scrollToDocIdRef = useRef<((docId: DocumentId) => void) | null>(null);
  const studioScrollRef = useRef<HTMLDivElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const [schemaDialogOpen, setSchemaDialogOpen] = useState(false);
  const [healthAuditOpen, setHealthAuditOpen] = useState(false);
  const [surfaceTab, setSurfaceTab] = useState<"documents" | "highlights">("documents");

  const state = useLibraryWorkspace({ ...props, scrollToDocIdRef });
  const {
    t,
    navigation,
    isReadOnly,
    viewMode,
    selectedDocId,
    setSelectedDocIds,
    bulkTagPopoverOpen,
    setBulkTagPopoverOpen,
    bulkTagDraft,
    setBulkTagDraft,
    studioDocId,
    handleCloseStudioDoc,
    tagFilter,
    spaces,
    activeSpaces,
    allDocs,
    activeSpace,
    selectedDocs,
    handleViewModeChange,
    bulkMoveSpaceMutation,
    bulkAddTagMutation,
    bulkPinMutation,
    bulkTrashMutation,
  } = state;

  const saveContextPackMutation = useSaveContextPackMutation(() => setSelectedDocIds(new Set()));
  const uploadPdfMutation = useUploadLibraryPdfMutation((docId) =>
    navigation.openDocument(docId),
  );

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

  const shouldPinSelected = selectedDocs.some((d) => !d.pinned);

  return (
    <WorkspaceLayout
      header={
        <LibraryToolbarHeader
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
        {!isReadOnly && (
          <input
            accept=".pdf,application/pdf"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              uploadPdfMutation.mutate({ file, spaceId: activeSpace?.id });
            }}
            ref={pdfInputRef}
            type="file"
          />
        )}

        {surfaceTab === "highlights" ? (
          <LibraryHighlightsMode
            activeSpaceId={activeSpace?.id}
            isReadOnly={isReadOnly}
            onOpenDocument={(docId, opts) =>
              navigation.openDocument(
                docId,
                opts?.highlightId ? { highlight: opts.highlightId } : undefined,
              )
            }
            spaces={spaces}
            tagFilter={tagFilter}
          />
        ) : viewMode !== "list" ? (
          <LibraryStudioContentPane
            onOpenSchemaDialog={() => setSchemaDialogOpen(true)}
            scrollToDocIdRef={scrollToDocIdRef}
            state={state}
            studioScrollRef={studioScrollRef}
          />
        ) : (
          <LibrarySplitMasterDetail scrollToDocIdRef={scrollToDocIdRef} state={state} />
        )}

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

        {!isReadOnly && selectedDocs.length > 0 && (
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
              onBulkSaveContextPack={() => {
                const packName = activeSpace
                  ? `${activeSpace.name} (${selectedDocs.length})`
                  : `${t("library.title")} (${selectedDocs.length})`;
                saveContextPackMutation.mutate({
                  name: packName,
                  docIds: selectedDocs.map((d) => d.id),
                });
              }}
              onBulkTagDraftChange={setBulkTagDraft}
              onBulkTagPopoverOpenChange={setBulkTagPopoverOpen}
              onBulkTrash={() => bulkTrashMutation.mutate()}
              pinPending={bulkPinMutation.isPending}
              savePackPending={saveContextPackMutation.isPending}
              selectedCount={selectedDocs.length}
              shouldPin={shouldPinSelected}
              tagPending={bulkAddTagMutation.isPending}
              trashPending={bulkTrashMutation.isPending}
            />
          </FloatingBulkActionBar>
        )}
      </div>
    </WorkspaceLayout>
  );
}

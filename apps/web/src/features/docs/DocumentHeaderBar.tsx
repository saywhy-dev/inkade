import type {
  AttachmentRecord,
  DocumentId,
  DocumentRecord,
  DocumentStatus,
  DocumentSummary,
  PropertyFieldDefinition,
  Space,
  SpaceId,
  DocumentAutosaveStatus,
} from "@inkade/core";
import { TypographySettingsPanel, type ReaderTypographyPrefs } from "@inkade/editor/core";
import type { DocumentSyncStatus } from "@inkade/client-runtime";
import { PaneHeader, Popover, PopoverPopup } from "@inkade/ui";
import type React from "react";
import { useRef, useState } from "react";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import {
  InlineDocumentTitle,
  type InlineDocumentTitleCommitOptions,
  type InlineDocumentTitleHandle,
} from "../shell/InlineDocumentTitle.tsx";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { DocumentHeroAttachmentsTray } from "./DocumentAttachmentsStrip.tsx";
import { DocumentHeaderActionRow } from "./DocumentHeaderActionRow.tsx";
import { DocumentHeaderTitle } from "./DocumentHeaderTitle.tsx";
import { DocumentHeroIdentityControls } from "./DocumentHeroIdentityControls.tsx";
import { DocumentPropertiesGrid } from "./DocumentPropertiesGrid.tsx";
import { InlineDocumentMetaStrip } from "./InlineDocumentMetaStrip.tsx";
import type { SplitMode } from "./types.ts";

export interface DocumentHeaderBarProps {
  readonly part?: "all" | "bar" | "hero" | undefined;
  readonly doc: DocumentRecord | null;
  readonly space: {
    readonly current: Space | null;
    readonly name: string;
    readonly activeSpaces: readonly Space[];
    readonly schemaFields: readonly PropertyFieldDefinition[];
    readonly schemaLoading?: boolean | undefined;
    readonly workspaceDocs: readonly DocumentSummary[];
  };
  readonly attachments?: {
    readonly items: readonly AttachmentRecord[];
    readonly baseUrl: string;
    readonly onDownload?: ((event: React.MouseEvent<HTMLAnchorElement>, att: AttachmentRecord) => void) | undefined;
  } | undefined;
  readonly draft: {
    readonly sessionKey?: string | undefined;
    readonly isUnmaterialized?: boolean | undefined;
    readonly titleRef: React.RefObject<InlineDocumentTitleHandle | null>;
    readonly onDraftTitleChange?: ((nextTitle: string) => void) | undefined;
    readonly onCommitTitle: (nextTitle: string, targetDocumentId?: string, options?: InlineDocumentTitleCommitOptions) => void;
  };
  readonly view: {
    readonly isReadOnly: boolean;
    readonly embeddedInList: boolean;
    readonly listPaneHidden: boolean;
    readonly hideHeaderActions: boolean;
    readonly editing: boolean;
    readonly editorMode: "rich" | "source";
    readonly showFormatBar: boolean;
    readonly showAgentDiff: boolean;
    readonly isLgUp: boolean;
    readonly splitMode: SplitMode;
    readonly tocCount: number;
    readonly shareViewerContext: boolean;
    readonly annotationsCount?: number | undefined;
  };
  readonly save: {
    readonly isDirty: boolean;
    readonly autosaveStatus: DocumentAutosaveStatus;
    readonly hasConflict: boolean;
    readonly pending: boolean;
    readonly syncBacklinks: boolean;
    readonly syncStatus?: DocumentSyncStatus | undefined;
    readonly syncConflictMutationId?: string | null | undefined;
    readonly onOpenConflict?: (() => void) | undefined;
  };
  readonly typography: {
    readonly prefs: ReaderTypographyPrefs;
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
    readonly onChange: (next: ReaderTypographyPrefs) => void;
  };
  readonly navActions: {
    readonly onNavigateBack: () => void;
    readonly backLabel?: string | undefined;
    readonly onNavigateTag?: ((tag: string) => void) | undefined;
    readonly onBackToList?: (() => void) | undefined;
    readonly onNavigateSpace: (spaceId: SpaceId) => void;
    readonly onNavigateDocument: (docId: DocumentId) => void;
    readonly onToggleListPane?: (() => void) | undefined;
    readonly onOpenMobileToc: () => void;
    readonly onOpenAnnotations?: (() => void) | undefined;
    readonly onFocusEditorStart?: (() => void) | undefined;
  };
  readonly docActions: {
    readonly onToggleAgentDiff: () => void;
    readonly onOpenHistoryReview?: (() => void) | undefined;
    readonly onSetEditorMode: (next: "rich" | "source") => void;
    readonly onToggleFormatBar: () => void;
    readonly onImmediateSave: () => void;
    readonly onLockReadMode: () => void;
    readonly onEnterEditMode: () => void;
    readonly onTogglePin: () => void;
    readonly onOpenDispatch: () => void;
    readonly onToggleFind: () => void;
    readonly onOpenPresentation: () => void;
    readonly onToggleShareViewerContext: () => void;
    readonly onToggleSyncBacklinks: () => void;
    readonly onToggleSplitPane: () => void;
    readonly onOpenShare: () => void;
    readonly onMoveSpace: (spaceId: SpaceId) => void;
    readonly onUpdateTags: (nextTags: readonly string[]) => void;
    readonly onUpdateProps: (next: Record<string, unknown> | null) => void;
    readonly onUpdateIdentity?:
      | ((patch: { readonly icon?: string | null | undefined; readonly docStatus?: DocumentStatus | null | undefined }) => void)
      | undefined;
    readonly onExportMd: () => void;
    readonly onExportHtml: () => void;
    readonly onExportDocx: () => void;
    readonly onPrintPdf: () => void;
    readonly onTrash: () => void;
  };
}

export function DocumentHeaderBar({
  part = "all",
  doc,
  space,
  attachments,
  draft,
  view,
  save,
  typography,
  navActions,
  docActions,
}: DocumentHeaderBarProps): React.ReactElement | null {
  const actionsAnchorRef = useRef<HTMLDivElement | null>(null);
  const [attachmentsTrayOpen, setAttachmentsTrayOpen] = useState(false);
  const [propsComposerOpen, setPropsComposerOpen] = useState(false);
  if (!doc) return null;

  const headerTitle = <DocumentHeaderTitle doc={doc} navActions={navActions} save={save} space={space} view={view} />;
  const headerActions = !view.hideHeaderActions ? (
    <DocumentHeaderActionRow
      anchorRef={actionsAnchorRef}
      doc={doc}
      docActions={docActions}
      draftIsUnmaterialized={draft.isUnmaterialized}
      navActions={navActions}
      onOpenTypography={() => typography.onOpenChange(true)}
      save={save}
      space={space}
      view={view}
    />
  ) : null;

  const barAndDialogSection = (
    <>
      {view.embeddedInList ? (
        <PaneHeader
          actions={headerActions}
          className="px-3 lg:px-4"
          data-testid="document-header"
          seamGroup="docs"
        >
          {headerTitle}
        </PaneHeader>
      ) : (
        <ViewHeaderBar actions={headerActions} testId="document-header" title={headerTitle} />
      )}
      <Popover onOpenChange={typography.onOpenChange} open={typography.open}>
        <PopoverPopup align="end" anchor={actionsAnchorRef} className="w-[min(22rem,calc(100vw-1.5rem))] p-4" collisionPadding={12} side="bottom" sideOffset={8}>
          <TypographySettingsPanel onChange={typography.onChange} value={typography.prefs} />
        </PopoverPopup>
      </Popover>
    </>
  );
  if (part === "bar") return barAndDialogSection;

  const supportsDirectMarkdown = DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities.supportsDirectMarkdownEdit;
  const effectiveHeroReadOnly = view.isReadOnly || (supportsDirectMarkdown && !view.editing);
  const attachmentItems = attachments?.items ?? [];

  const heroSection = (
    <header className="group/hero relative flex flex-col gap-1.5 border-b border-[var(--inkade-divider)] pb-3" data-testid="document-hero">
      <div className="flex min-w-0 items-center gap-1.5">
        <DocumentHeroIdentityControls
          doc={doc}
          isReadOnly={effectiveHeroReadOnly}
          onUpdateIdentity={docActions.onUpdateIdentity}
        />
        <div className="min-w-0 flex-1">
          <InlineDocumentTitle
            allowEmpty={!doc.dailyDate}
            documentId={doc.id}
            onCommitTitle={draft.onCommitTitle}
            onDraftChange={draft.onDraftTitleChange}
            onEnterToBody={!effectiveHeroReadOnly && (view.editing || !supportsDirectMarkdown) ? navActions.onFocusEditorStart : undefined}
            readOnly={effectiveHeroReadOnly}
            ref={draft.titleRef}
            sessionKey={draft.sessionKey}
            title={doc.title}
          />
        </div>
      </div>
      <InlineDocumentMetaStrip
        activeSpaces={space.activeSpaces}
        attachmentsCount={attachmentItems.length}
        attachmentsOpen={attachmentsTrayOpen}
        doc={doc}
        isReadOnly={effectiveHeroReadOnly}
        onChangeSpace={docActions.onMoveSpace}
        onNavigateTag={navActions.onNavigateTag}
        onToggleAttachments={() => setAttachmentsTrayOpen((prev) => !prev)}
        onTogglePropsComposer={() => setPropsComposerOpen((prev) => !prev)}
        onUpdateTags={docActions.onUpdateTags}
        propsComposerOpen={propsComposerOpen}
        spaceSchemaFields={space.schemaFields}
      />
      {attachmentItems.length > 0 && attachments ? (
        <DocumentHeroAttachmentsTray
          attachmentBaseUrl={attachments.baseUrl}
          attachments={attachmentItems}
          documentId={draft.isUnmaterialized ? undefined : doc.id}
          isReadOnly={effectiveHeroReadOnly}
          onDownloadAttachment={attachments.onDownload}
          open={attachmentsTrayOpen}
        />
      ) : null}
      <DocumentPropertiesGrid
        addComposerOpen={propsComposerOpen}
        doc={doc}
        isReadOnly={effectiveHeroReadOnly}
        onAddComposerOpenChange={setPropsComposerOpen}
        onOpenDocument={navActions.onNavigateDocument}
        onUpdateProps={docActions.onUpdateProps}
        schemaFields={space.schemaFields}
        schemaLoading={space.schemaLoading}
        workspaceDocs={space.workspaceDocs}
      />
    </header>
  );
  if (part === "hero") return heroSection;

  return (
    <>
      {barAndDialogSection}
      {heroSection}
    </>
  );
}

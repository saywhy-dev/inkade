import type {
  DocumentId,
  DocumentRecord,
  DocumentSummary,
  PropertyFieldDefinition,
  Space,
  SpaceId,
} from "@inkade/core";
import { TypographySettingsPanel, type ReaderTypographyPrefs } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Popover, PopoverPopup } from "@inkade/ui";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import type React from "react";
import { useRef } from "react";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import {
  InlineDocumentTitle,
  type InlineDocumentTitleCommitOptions,
  type InlineDocumentTitleHandle,
} from "../shell/InlineDocumentTitle.tsx";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { DocumentHeaderActionRow } from "./DocumentHeaderActionRow.tsx";
import { DocumentHeaderTitle } from "./DocumentHeaderTitle.tsx";
import { InlineDocumentMetaStrip } from "./InlineDocumentMetaStrip.tsx";
import { getMissingRequiredSchemaFields } from "./inspector/helpers.ts";
import type { SplitMode } from "./types.ts";

export interface DocumentHeaderBarProps {
  readonly part?: "all" | "bar" | "hero" | undefined;
  readonly doc: DocumentRecord | null;
  readonly space: {
    readonly current: Space | null;
    readonly name: string;
    readonly activeSpaces: readonly Space[];
    readonly schemaFields: readonly PropertyFieldDefinition[];
    readonly workspaceDocs: readonly DocumentSummary[];
  };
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
  };
  readonly save: {
    readonly isDirty: boolean;
    readonly autosaveStatus: "idle" | "saving" | "saved" | "unsaved";
    readonly hasConflict: boolean;
    readonly pending: boolean;
    readonly syncBacklinks: boolean;
  };
  readonly typography: {
    readonly prefs: ReaderTypographyPrefs;
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
    readonly onChange: (next: ReaderTypographyPrefs) => void;
  };
  readonly navActions: {
    readonly onNavigateLibrary: () => void;
    readonly onBackToList?: (() => void) | undefined;
    readonly onNavigateSpace: (spaceId: SpaceId) => void;
    readonly onNavigateDocument: (docId: DocumentId) => void;
    readonly onToggleListPane?: (() => void) | undefined;
    readonly onOpenMobileToc: () => void;
    readonly onOpenInspectorProperties: () => void;
    readonly onFocusEditorStart?: (() => void) | undefined;
  };
  readonly docActions: {
    readonly onToggleAgentDiff: () => void;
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
  draft,
  view,
  save,
  typography,
  navActions,
  docActions,
}: DocumentHeaderBarProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const actionsAnchorRef = useRef<HTMLDivElement | null>(null);
  if (!doc) return null;

  const missingRequiredFields = getMissingRequiredSchemaFields(doc, space.schemaFields);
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
        <div className="flex h-[var(--inkade-subheader-h)] shrink-0 items-center justify-between gap-2 border-b border-[var(--inkade-divider)] px-3 lg:px-4" data-testid="document-header">
          {headerTitle}
          {headerActions}
        </div>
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

  const heroSection = (
    <header className="flex flex-col gap-2 border-b border-[var(--inkade-divider)] pb-3" data-testid="document-hero">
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
      <InlineDocumentMetaStrip
        activeSpaces={space.activeSpaces}
        doc={doc}
        isReadOnly={effectiveHeroReadOnly}
        onChangeSpace={docActions.onMoveSpace}
        onOpenDocument={navActions.onNavigateDocument}
        onUpdateProps={docActions.onUpdateProps}
        onUpdateTags={docActions.onUpdateTags}
        spaceSchemaFields={space.schemaFields}
        workspaceDocs={space.workspaceDocs}
      />
      {missingRequiredFields.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/25 bg-warning/8 px-3 py-1.5 text-xs text-warning-text" data-testid="hero-required-props-banner">
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <DangerTriangleIcon className="size-3.5 shrink-0" />
            <span className="truncate">{t("inspector.requiredMissingBanner", { count: missingRequiredFields.length })}</span>
            <span className="hidden truncate opacity-80 sm:inline">{missingRequiredFields.map((f) => f.label).join(", ")}</span>
          </span>
          <button className="shrink-0 cursor-pointer font-medium underline underline-offset-2 transition-colors hover:text-foreground" onClick={navActions.onOpenInspectorProperties} type="button">
            {t("inspector.fillInProperties")}
          </button>
        </div>
      )}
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

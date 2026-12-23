import type { DocumentRecord, DocumentSummary, OutlineNodeId, PdfExtractedPage, SelectionAnchor } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ProseMirrorOutlineEditor, type ProseMirrorOutlineEditorHandle } from "@inkade/editor/outline";
import { InlineCallout, SegmentedControl, SegmentedControlItem } from "@inkade/ui";
import type React from "react";
import { Suspense, useState } from "react";
import { lazyNamed } from "../../router/lazy-named.ts";
import { OutlineTreeSkeleton } from "../shell/ViewSkeletons.tsx";
import type { PdfStudyViewer } from "./PdfStudyViewer.tsx";

const LazyPdfStudyViewer = lazyNamed(() => import("./PdfStudyViewer.tsx"), "PdfStudyViewer");

type OutlineEditorProps = React.ComponentProps<typeof ProseMirrorOutlineEditor>;
type PdfViewerProps = React.ComponentProps<typeof PdfStudyViewer>;

export interface DocumentOutlineStageProps {
  readonly doc: DocumentRecord;
  readonly editorSessionKey?: string | undefined;
  readonly outlineEditorRef?: React.RefObject<ProseMirrorOutlineEditorHandle | null> | undefined;
  readonly isPending: boolean;
  readonly nodes: OutlineEditorProps["nodes"];
  readonly bindings: OutlineEditorProps["bindings"];
  readonly highlightedNodeId: OutlineNodeId | null;
  readonly findOpen: boolean;
  readonly onFindOpenChange: (open: boolean) => void;
  readonly isReadOnly: boolean;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly pdfAsset: {
    readonly id: PdfViewerProps["assetId"];
    readonly annotations: PdfViewerProps["annotations"];
    readonly pageCount: number;
    readonly extractedPages?: readonly PdfExtractedPage[] | undefined;
  } | null;
  readonly distillingPdfPage: number | null;
  readonly activePdfAnnotationId: string | null;
  readonly activePdfPage: number | null;
  readonly fetchPdfBytes: PdfViewerProps["fetchPdfBytes"];
  readonly onCreatePdfAnnotation: PdfViewerProps["onCreateAnnotation"];
  readonly onDeletePdfAnnotation: PdfViewerProps["onDeleteAnnotation"];
  readonly onDistillPdfPage: PdfViewerProps["onDistillPage"];
  readonly onBatchMutate: OutlineEditorProps["onBatchMutate"];
  readonly onClickTag: OutlineEditorProps["onClickTag"];
  readonly onCopyBlockLink: OutlineEditorProps["onCopyBlockLink"];
  readonly onCreateMirror: OutlineEditorProps["onCreateMirror"];
  readonly onDispatchNode: OutlineEditorProps["onDispatchToAde"];
  readonly onPromoteToArticle?: OutlineEditorProps["onPromoteToArticle"];
  readonly onOpenBlockDeepLink: OutlineEditorProps["onOpenBlockDeepLink"];
  readonly onOpenDocument: OutlineEditorProps["onOpenDocument"];
  readonly onOpenMirroredSource: OutlineEditorProps["onOpenMirroredSource"];
  readonly onOpenPdfCitation: OutlineEditorProps["onOpenPdfCitation"];
  readonly onSearchWorkspaceNodes: OutlineEditorProps["onSearchWorkspaceNodes"];
  readonly resolveTagColor?: OutlineEditorProps["resolveTagColor"];
}

export function DocumentOutlineStage(props: DocumentOutlineStageProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [compactPdfPane, setCompactPdfPane] = useState<"source" | "outline">("source");
  if (props.isPending) return <OutlineTreeSkeleton rows={6} showToolbar />;

  const outlineEditor = (
    <ProseMirrorOutlineEditor
      bindings={props.bindings}
      documentId={props.doc.id}
      editorSessionKey={props.editorSessionKey}
      findOpen={props.findOpen}
      hideRootBreadcrumbTitle
      highlightedNodeId={props.highlightedNodeId}
      nodes={props.nodes}
      onBatchMutate={props.onBatchMutate}
      onClickTag={props.onClickTag}
      onCopyBlockLink={props.onCopyBlockLink}
      onCreateMirror={props.onCreateMirror}
      onDispatchToAde={props.onDispatchNode}
      onFindOpenChange={props.onFindOpenChange}
      onOpenBlockDeepLink={props.onOpenBlockDeepLink}
      onOpenDocument={props.onOpenDocument}
      onOpenMirroredSource={props.onOpenMirroredSource}
      onOpenPdfCitation={props.onOpenPdfCitation}
      onPromoteToArticle={props.onPromoteToArticle}
      onSearchWorkspaceNodes={props.onSearchWorkspaceNodes}
      readOnly={props.isReadOnly}
      ref={props.outlineEditorRef}
      resolveTagColor={props.resolveTagColor}
      rootTitle={props.doc.title}
      workspaceDocs={props.workspaceDocs}
    />
  );

  if (!props.pdfAsset) return outlineEditor;
  const extracting = props.pdfAsset.pageCount === 0 && (props.pdfAsset.extractedPages?.length ?? 0) === 0;

  return (
    <div className="flex flex-col gap-3" data-slot="pdf-study-split">
      <div className="flex items-center lg:hidden" data-testid="pdf-study-compact-switcher">
        <SegmentedControl aria-label={t("pdfStudy.paneSwitcherAria")} className="w-full" size="sm">
          <SegmentedControlItem
            className="flex-1"
            onClick={() => setCompactPdfPane("source")}
            pressed={compactPdfPane === "source"}
          >
            {t("pdfStudy.paneSourceTab")}
          </SegmentedControlItem>
          <SegmentedControlItem
            className="flex-1"
            onClick={() => setCompactPdfPane("outline")}
            pressed={compactPdfPane === "outline"}
          >
            {t("pdfStudy.paneOutlineTab")}
          </SegmentedControlItem>
        </SegmentedControl>
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div
          className={`${
            compactPdfPane === "source" ? "flex" : "hidden lg:flex"
          } h-[65vh] min-h-[420px] flex-col overflow-hidden rounded-xl border border-border/80 bg-muted/20 lg:sticky lg:top-3 lg:h-[calc(100vh-10.5rem)]`}
        >
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center p-6 text-xs text-muted-foreground">
                {t("pdfStudy.loadingPdf")}
              </div>
            }
          >
            <LazyPdfStudyViewer
              annotations={props.pdfAsset.annotations}
              assetId={props.pdfAsset.id}
              distillingPage={props.distillingPdfPage}
              extracting={extracting}
              fetchPdfBytes={props.fetchPdfBytes}
              focusAnnotationId={props.activePdfAnnotationId}
              focusPage={props.activePdfPage}
              onCreateAnnotation={props.onCreatePdfAnnotation}
              onDeleteAnnotation={props.onDeletePdfAnnotation}
              onDistillPage={props.onDistillPdfPage}
              readOnly={props.isReadOnly}
            />
          </Suspense>
        </div>
        <div className={`${compactPdfPane === "outline" ? "block" : "hidden lg:block"} min-w-0`}>
          {outlineEditor}
          {props.nodes.length <= 1 ? (
            <InlineCallout className="mt-3" tone="neutral">
              {t("pdfStudy.outlineCompanionHint")}
            </InlineCallout>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export type { SelectionAnchor };

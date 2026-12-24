import {
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type EntityCommentId,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type OutlineNode,
  type RelatedDocumentHit,
  type Space,
} from "@inkade/core";
import type { MobileCanvasTocHeading } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import React, { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  MOBILE_NATIVE_I18N_KEYS,
  MobileBottomSheet,
  MobileSegmentedControl,
} from "../components/native/index.ts";
import {
  computeDocumentInspectorStats,
  filterRelatedByHideSameTag,
  type DocumentInspectorStats,
} from "./document-inspector-helpers.ts";
import {
  AnnotationsTabView,
  BacklinksTabView,
  RelatedDocsTabView,
  TocTabView,
} from "./DocumentRelationsTabs.tsx";
import {
  DocumentStatsTabView,
  type SplitMetricNumeral,
} from "./DocumentStatsTabView.tsx";

export {
  type DocumentInspectorStats,
  type SplitMetricNumeral,
};

const MAX_RELATED_RESURFACING_ITEMS = 3 as const;

export type DocumentRelationsTab = "toc" | "annotations" | "backlinks" | "related" | "stats";

export interface DocumentRelationsSheetProps {
  readonly visible: boolean;
  readonly initialTab?: DocumentRelationsTab | undefined;
  readonly focusedCommentId?: string | null | undefined;
  readonly document?: DocumentRecord | undefined;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
  readonly tocHeadings: readonly MobileCanvasTocHeading[];
  readonly onSelectHeading: (headingId: string) => void;
  readonly spaces?: readonly Space[] | undefined;
  readonly comments: readonly EntityCommentRecord[];
  readonly backlinks: readonly EntityLinkRecord[];
  readonly relatedDocs: readonly RelatedDocumentHit[];
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly onNavigateDocument: (documentId: DocumentId) => void;
  readonly onTabChange?: ((tab: DocumentRelationsTab) => void) | undefined;
  readonly onLocateComment?: ((comment: EntityCommentRecord) => void) | undefined;
  readonly onToggleResolveComment?:
    | ((comment: EntityCommentRecord) => void)
    | undefined;
  readonly onDeleteComment?: ((commentId: EntityCommentId) => void) | undefined;
  readonly onClose: () => void;
}

const EMPTY_TAGS: readonly string[] = [];

function useRelationsSheetData(args: {
  readonly document?: DocumentRecord | undefined;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
  readonly spaces?: readonly Space[] | undefined;
  readonly comments: readonly EntityCommentRecord[];
  readonly backlinks: readonly EntityLinkRecord[];
  readonly relatedDocs: readonly RelatedDocumentHit[];
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly hideSameTag: boolean;
}) {
  const { document, outlineNodes, spaces, comments, backlinks, relatedDocs, workspaceDocs, hideSameTag } = args;
  const { t } = useInkadeTranslation();
  const currentDocTags = document?.tags ?? EMPTY_TAGS;

  const matchedSpace = useMemo(() => {
    if (!document || !spaces || spaces.length === 0) return null;
    return spaces.find((sp) => sp.id === document.spaceId) ?? null;
  }, [document, spaces]);

  const filteredRelated = useMemo(
    () =>
      filterRelatedByHideSameTag(relatedDocs, currentDocTags, hideSameTag).slice(
        0,
        MAX_RELATED_RESURFACING_ITEMS,
      ),
    [currentDocTags, hideSameTag, relatedDocs],
  );

  const stats = useMemo(
    () => computeDocumentInspectorStats(document, outlineNodes),
    [document, outlineNodes],
  );

  const docTitleById = useMemo(() => {
    const map = new Map<string, string>();
    const fallback = t("common.untitled");
    for (const doc of workspaceDocs) map.set(doc.id, resolveDocumentDisplayTitle(doc, fallback));
    return map;
  }, [t, workspaceDocs]);

  const tabOptions = useMemo(
    () => [
      {
        value: "toc" as const,
        label: t(MOBILE_NATIVE_I18N_KEYS.doc.tocTitle),
        testID: "doc-relations-tab-toc",
      },
      {
        value: "annotations" as const,
        label: t(MOBILE_NATIVE_I18N_KEYS.doc.annotationsTab),
        testID: "doc-relations-tab-annotations",
        ...(comments.length > 0 ? { count: comments.length } : {}),
      },
      {
        value: "backlinks" as const,
        label: t(MOBILE_NATIVE_I18N_KEYS.doc.backlinksTab),
        testID: "doc-relations-tab-backlinks",
        ...(backlinks.length > 0 ? { count: backlinks.length } : {}),
      },
      {
        value: "related" as const,
        label: t(MOBILE_NATIVE_I18N_KEYS.doc.relatedTab),
        testID: "doc-relations-tab-related",
        ...(filteredRelated.length > 0 ? { count: filteredRelated.length } : {}),
      },
      {
        value: "stats" as const,
        label: t("mobile.doc.statsTab"),
        testID: "doc-relations-tab-stats",
      },
    ],
    [backlinks.length, comments.length, filteredRelated.length, t],
  );

  return { currentDocTags, matchedSpace, filteredRelated, stats, docTitleById, tabOptions };
}

export function DocumentRelationsSheet({
  visible,
  initialTab = "annotations",
  focusedCommentId,
  document,
  outlineNodes,
  tocHeadings,
  onSelectHeading,
  spaces,
  comments,
  backlinks,
  relatedDocs,
  workspaceDocs,
  onNavigateDocument,
  onTabChange,
  onLocateComment,
  onToggleResolveComment,
  onDeleteComment,
  onClose,
}: DocumentRelationsSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [activeTab, setActiveTab] = useState<DocumentRelationsTab>(initialTab);
  const [hideSameTag, setHideSameTag] = useState(false);
  const [prevResetTrigger, setPrevResetTrigger] = useState({ visible, initialTab });
  if (
    prevResetTrigger.visible !== visible ||
    prevResetTrigger.initialTab !== initialTab
  ) {
    setPrevResetTrigger({ visible, initialTab });
    if (visible) {
      setActiveTab(initialTab);
    }
  }

  const { currentDocTags, matchedSpace, filteredRelated, stats, docTitleById, tabOptions } =
    useRelationsSheetData({
      document,
      outlineNodes,
      spaces,
      comments,
      backlinks,
      relatedDocs,
      workspaceDocs,
      hideSameTag,
    });

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      title={t("mobile.doc.relationsTitle")}
      detent="tall"
      testID="doc-relations-sheet"
    >
      <View style={styles.relationsBody}>
        <MobileSegmentedControl
          variant="pill"
          options={tabOptions}
          value={activeTab}
          onChange={(nextTab) => {
            setActiveTab(nextTab);
            onTabChange?.(nextTab);
          }}
          accessibilityLabel={t("mobile.doc.relationsTitle")}
        />
        {activeTab === "toc" ? (
          <TocTabView
            headings={tocHeadings}
            onSelectHeading={onSelectHeading}
            onClose={onClose}
          />
        ) : null}
        {activeTab === "annotations" ? (
          <AnnotationsTabView
            comments={comments}
            focusedCommentId={focusedCommentId}
            onLocateComment={onLocateComment}
            onToggleResolveComment={onToggleResolveComment}
            onDeleteComment={onDeleteComment}
          />
        ) : null}
        {activeTab === "backlinks" ? (
          <BacklinksTabView
            backlinks={backlinks}
            docTitleById={docTitleById}
            onClose={onClose}
            onNavigateDocument={onNavigateDocument}
          />
        ) : null}
        {activeTab === "related" ? (
          <RelatedDocsTabView
            filteredRelated={filteredRelated}
            hideSameTag={hideSameTag}
            onChangeHideSameTag={setHideSameTag}
            onClose={onClose}
            onNavigateDocument={onNavigateDocument}
          />
        ) : null}
        {activeTab === "stats" ? (
          <DocumentStatsTabView
            document={document}
            matchedSpace={matchedSpace}
            stats={stats}
            tagCount={currentDocTags.length}
          />
        ) : null}
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  relationsBody: { gap: 14 },
});

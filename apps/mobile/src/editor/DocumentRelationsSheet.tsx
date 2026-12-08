import {
  resolveDocumentDisplayTitle,
  type DocumentHighlight,
  type DocumentId,
  type DocumentLink,
  type DocumentRecord,
  type DocumentSummary,
  type HighlightId,
  type OutlineNode,
  type RelatedDocumentHit,
  type Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React, { useEffect, useMemo, useState } from "react";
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
} from "./DocumentRelationsTabs.tsx";
import {
  DocumentStatsTabView,
  splitLocalizedMetricNumeral,
  type SplitMetricNumeral,
} from "./DocumentStatsTabView.tsx";

export {
  computeDocumentInspectorStats,
  filterRelatedByHideSameTag,
  splitLocalizedMetricNumeral,
  type DocumentInspectorStats,
  type SplitMetricNumeral,
};

export const MAX_RELATED_RESURFACING_ITEMS = 3 as const;

export type DocumentRelationsTab = "annotations" | "backlinks" | "related" | "stats";

export interface DocumentRelationsSheetProps {
  readonly visible: boolean;
  readonly initialTab?: DocumentRelationsTab | undefined;
  readonly focusedHighlightId?: string | null | undefined;
  readonly document?: DocumentRecord | undefined;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
  readonly spaces?: readonly Space[] | undefined;
  readonly highlights: readonly DocumentHighlight[];
  readonly backlinks: readonly DocumentLink[];
  readonly relatedDocs: readonly RelatedDocumentHit[];
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly onNavigateDocument: (documentId: DocumentId) => void;
  readonly onToggleResolveHighlight?:
    | ((highlight: DocumentHighlight) => void)
    | undefined;
  readonly onDeleteHighlight?: ((highlightId: HighlightId) => void) | undefined;
  readonly onClose: () => void;
}

const EMPTY_TAGS: readonly string[] = [];

function useRelationsSheetData(args: {
  readonly document?: DocumentRecord | undefined;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
  readonly spaces?: readonly Space[] | undefined;
  readonly highlights: readonly DocumentHighlight[];
  readonly backlinks: readonly DocumentLink[];
  readonly relatedDocs: readonly RelatedDocumentHit[];
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly hideSameTag: boolean;
}) {
  const { document, outlineNodes, spaces, highlights, backlinks, relatedDocs, workspaceDocs, hideSameTag } = args;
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
        value: "annotations" as const,
        label: t(MOBILE_NATIVE_I18N_KEYS.doc.annotationsTab),
        ...(highlights.length > 0 ? { count: highlights.length } : {}),
      },
      {
        value: "backlinks" as const,
        label: t(MOBILE_NATIVE_I18N_KEYS.doc.backlinksTab),
        ...(backlinks.length > 0 ? { count: backlinks.length } : {}),
      },
      {
        value: "related" as const,
        label: t(MOBILE_NATIVE_I18N_KEYS.doc.relatedTab),
        ...(filteredRelated.length > 0 ? { count: filteredRelated.length } : {}),
      },
      { value: "stats" as const, label: t("mobile.doc.statsTab") },
    ],
    [backlinks.length, filteredRelated.length, highlights.length, t],
  );

  return { currentDocTags, matchedSpace, filteredRelated, stats, docTitleById, tabOptions };
}

export function DocumentRelationsSheet({
  visible,
  initialTab = "annotations",
  focusedHighlightId,
  document,
  outlineNodes,
  spaces,
  highlights,
  backlinks,
  relatedDocs,
  workspaceDocs,
  onNavigateDocument,
  onToggleResolveHighlight,
  onDeleteHighlight,
  onClose,
}: DocumentRelationsSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [activeTab, setActiveTab] = useState<DocumentRelationsTab>(initialTab);
  const [hideSameTag, setHideSameTag] = useState(false);

  useEffect(() => {
    if (visible) setActiveTab(initialTab);
  }, [initialTab, visible]);

  const { currentDocTags, matchedSpace, filteredRelated, stats, docTitleById, tabOptions } =
    useRelationsSheetData({
      document,
      outlineNodes,
      spaces,
      highlights,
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
          onChange={setActiveTab}
          accessibilityLabel={t("mobile.doc.relationsTitle")}
        />
        {activeTab === "annotations" ? (
          <AnnotationsTabView
            highlights={highlights}
            focusedHighlightId={focusedHighlightId}
            onToggleResolveHighlight={onToggleResolveHighlight}
            onDeleteHighlight={onDeleteHighlight}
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

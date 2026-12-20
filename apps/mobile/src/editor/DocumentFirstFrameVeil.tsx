import {
  DOCUMENT_KINDS,
  MOBILE_CANVAS_MODES,
  stripLeadingDuplicateTitle,
  type DocumentRecord,
  type MobileCanvasMode,
  type OutlineNode,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React, { useMemo } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { splitMarkdownBlocks } from "../components/native/markdown-blocks.ts";
import { NativeInlineMarkdown } from "../components/native/NativeInlineMarkdown.tsx";
import { renderFallbackMarkdownBlock } from "../components/native/NativeRichTextFallbackBlock.tsx";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";

const MAX_FIRST_FRAME_ARTICLE_BLOCKS = 60;
const MAX_FIRST_FRAME_OUTLINE_ROWS = 80;
const MAX_OUTLINE_INDENT_DEPTH = 6;
const OUTLINE_INDENT_STEP_PX = 18;

export interface OutlinePreviewRow {
  readonly node: OutlineNode;
  readonly depth: number;
  readonly text: string;
}

export interface DocumentFirstFrameVeilProps {
  readonly document: DocumentRecord;
  readonly displayTitle: string;
  readonly mode: MobileCanvasMode;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
  readonly outlineLoading?: boolean | undefined;
  readonly hasDeepLinkAnchor?: boolean | undefined;
  readonly onOpenWikilink?: ((target: string) => void) | undefined;
  readonly onOpenLink?: ((url: string) => void) | undefined;
}

function compareOrderKeys(a: OutlineNode, b: OutlineNode): number {
  if (a.orderKey < b.orderKey) return -1;
  if (a.orderKey > b.orderKey) return 1;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

/**
 * Flattens active outline nodes in visual DFS order for the 0 ms native read first-frame,
 * keeping parent indentation and collapsed-subtree boundaries intact.
 */
export function buildOutlinePreviewRows(
  nodes: readonly OutlineNode[] | undefined,
  maxRows = MAX_FIRST_FRAME_OUTLINE_ROWS,
): readonly OutlinePreviewRow[] {
  if (!nodes || nodes.length === 0) return [];

  const activeById = new Map<string, OutlineNode>();
  for (const node of nodes) {
    if (node.deletedAt === null) {
      activeById.set(node.id, node);
    }
  }

  const childrenByParent = new Map<string | null, OutlineNode[]>();
  for (const node of activeById.values()) {
    const parentKey =
      node.parentNodeId !== null && activeById.has(node.parentNodeId) ? node.parentNodeId : null;
    const list = childrenByParent.get(parentKey);
    if (list) {
      list.push(node);
    } else {
      childrenByParent.set(parentKey, [node]);
    }
  }

  for (const list of childrenByParent.values()) {
    list.sort(compareOrderKeys);
  }

  const rows: OutlinePreviewRow[] = [];
  const visited = new Set<string>();

  const walk = (parentId: string | null, depth: number): void => {
    const children = childrenByParent.get(parentId);
    if (!children) return;
    for (const node of children) {
      if (rows.length >= maxRows || visited.has(node.id)) return;
      visited.add(node.id);
      const text = node.contentMarkdown.trim() || node.contentText.trim();
      rows.push({
        node,
        depth: Math.min(depth, MAX_OUTLINE_INDENT_DEPTH),
        text,
      });
      if (!node.collapsed) {
        walk(node.id, depth + 1);
      }
    }
  };

  walk(null, 0);
  return rows;
}

function OutlinePreviewMarker({
  node,
  color,
}: {
  readonly node: OutlineNode;
  readonly color: string;
}): React.ReactElement {
  let glyph = "•";
  if (node.checked === true) glyph = "☑";
  else if (node.checked === false) glyph = "☐";
  return (
    <Text style={[styles.outlineBullet, { color }]} maxFontSizeMultiplier={1.2}>
      {glyph}
    </Text>
  );
}

/**
 * 0 ms native read first-frame veil rendered while the interactive WebView warms underneath.
 * - `article` / `clip`: renders title + native prose blocks via `NativeRichTextFallbackBlock`.
 * - `outline`: renders indented preview rows built from `outlineNodes` (never empty markdown).
 * - Deep links (`?nodeId=` / `?commentId=`) or `mode === "edit"`: renders a lightweight transition
 *   placeholder card without full-top prose so the viewport never jumps on ready scroll.
 */
export function DocumentFirstFrameVeil({
  document,
  displayTitle,
  mode,
  outlineNodes,
  outlineLoading = false,
  hasDeepLinkAnchor = false,
  onOpenWikilink,
  onOpenLink,
}: DocumentFirstFrameVeilProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const usePaperPalette = theme.paperMode === "sepia";
  const canvasBg = usePaperPalette ? theme.colors.paper.background : theme.colors.canvas;
  const textColor = usePaperPalette ? theme.colors.paper.foreground : theme.colors.foreground;
  const mutedColor = usePaperPalette
    ? theme.colors.paper.mutedForeground
    : theme.colors.mutedForeground;
  const cardBg = usePaperPalette ? theme.colors.paper.card : theme.colors.elevatedSurface;
  const borderColor = usePaperPalette ? theme.colors.paper.border : theme.colors.hairline;

  const isTransitionCard = hasDeepLinkAnchor || mode === MOBILE_CANVAS_MODES.byKey.Edit;

  const articleBlocks = useMemo(() => {
    if (isTransitionCard || document.kind === DOCUMENT_KINDS.byKey.Outline) return [];
    const cleanBody = stripLeadingDuplicateTitle(document.contentMarkdown, displayTitle);
    return splitMarkdownBlocks(cleanBody).slice(0, MAX_FIRST_FRAME_ARTICLE_BLOCKS);
  }, [displayTitle, document.contentMarkdown, document.kind, isTransitionCard]);

  const outlineRows = useMemo(() => {
    if (isTransitionCard || document.kind !== DOCUMENT_KINDS.byKey.Outline) return [];
    return buildOutlinePreviewRows(outlineNodes);
  }, [document.kind, isTransitionCard, outlineNodes]);

  if (isTransitionCard) {
    const statusLabel =
      mode === MOBILE_CANVAS_MODES.byKey.Edit ? t("mobile.doc.editMode") : t("mobile.common.loading");
    return (
      <View
        testID="doc-native-first-frame"
        style={[styles.overlay, styles.transitionWrap, { backgroundColor: canvasBg }]}
      >
        <View
          testID="doc-first-frame-transition-card"
          style={[
            styles.transitionCard,
            {
              backgroundColor: cardBg,
              borderColor,
              borderWidth: theme.borderWidth,
              borderRadius: theme.radii.card,
            },
          ]}
        >
          <Text
            testID="doc-first-frame-title"
            numberOfLines={2}
            style={[styles.transitionTitle, { color: textColor }]}
          >
            {displayTitle}
          </Text>
          <Text style={[styles.transitionStatus, { color: mutedColor }]}>{statusLabel}</Text>
        </View>
      </View>
    );
  }

  let bodySection: React.ReactNode = null;
  if (document.kind === DOCUMENT_KINDS.byKey.Outline) {
    if (outlineRows.length > 0) {
      bodySection = (
        <View testID="doc-first-frame-outline-list" style={styles.outlineList}>
          {outlineRows.map((row) => (
            <View
              key={row.node.id}
              testID={`doc-first-frame-outline-row-${row.node.id}`}
              style={[
                styles.outlineRow,
                row.depth > 0 ? { paddingLeft: row.depth * OUTLINE_INDENT_STEP_PX } : undefined,
              ]}
            >
              <OutlinePreviewMarker node={row.node} color={mutedColor} />
              <View style={styles.outlineRowBody}>
                {row.text ? (
                  <NativeInlineMarkdown
                    text={row.text}
                    color={textColor}
                    selectable
                    onOpenWikilink={onOpenWikilink}
                    onOpenLink={onOpenLink}
                    style={[
                      styles.outlineText,
                      row.node.checked === true ? styles.checkedRow : undefined,
                    ]}
                  />
                ) : null}
              </View>
            </View>
          ))}
        </View>
      );
    } else if (outlineLoading) {
      bodySection = (
        <Text style={[styles.outlineLoadingText, { color: mutedColor }]}>
          {t("mobile.common.loading")}
        </Text>
      );
    }
  } else {
    bodySection = (
      <View testID="doc-first-frame-article-body" style={styles.articleBody}>
        {articleBlocks.map((block, index) =>
          renderFallbackMarkdownBlock(block, index, theme, usePaperPalette, false, true, {
            onOpenWikilink,
            onOpenLink,
          }),
        )}
      </View>
    );
  }

  return (
    <ScrollView
      testID="doc-native-first-frame"
      style={[styles.overlay, { backgroundColor: canvasBg }]}
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
    >
      <Text
        selectable
        testID="doc-first-frame-title"
        style={[styles.title, { color: textColor }]}
      >
        {displayTitle}
      </Text>

      {bodySection}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 1,
  },
  transitionWrap: {
    paddingHorizontal: 20,
    paddingTop: 28,
    alignItems: "center",
  },
  transitionCard: {
    width: "100%",
    maxWidth: 420,
    paddingHorizontal: 18,
    paddingVertical: 16,
    gap: 6,
  },
  transitionTitle: {
    fontSize: 17,
    fontWeight: "600",
    lineHeight: 23,
  },
  transitionStatus: {
    fontSize: 13,
    lineHeight: 18,
  },
  scrollContent: {
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 36,
    gap: 12,
  },
  title: {
    fontSize: 24,
    lineHeight: 31,
    fontWeight: "700",
  },
  articleBody: {
    gap: 10,
  },
  outlineList: {
    gap: 8,
  },
  outlineRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  outlineBullet: {
    width: 16,
    fontSize: 15,
    lineHeight: 22,
    textAlign: "center",
    fontWeight: "600",
  },
  outlineRowBody: {
    flex: 1,
    minWidth: 0,
  },
  outlineText: {
    fontSize: 16,
    lineHeight: 22,
  },
  checkedRow: {
    textDecorationLine: "line-through",
    opacity: 0.72,
  },
  outlineLoadingText: {
    fontSize: 14,
    lineHeight: 20,
  },
});

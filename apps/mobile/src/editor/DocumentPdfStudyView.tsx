import {
  HIGHLIGHT_COLORS,
  type DocumentAsset,
  type HighlightColor,
  type PdfAnnotation,
} from "@inkade/core";
import {
  MOBILE_PAPER_MODES,
  type MobilePdfStudyView,
  MOBILE_PDF_STUDY_VIEWS,
} from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowLeftIcon } from "@solar-icons/react-native/linear/alt-arrow-left";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { HighlighterIcon } from "@solar-icons/react-native/linear/highlighter";
import { MinusIcon } from "@solar-icons/react-native/linear/minus";
import { StarsMinimalisticIcon } from "@solar-icons/react-native/linear/stars-minimalistic";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import React, { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  MobileButton,
  MobileEmptyState,
  MobileInput,
  MobileSegmentedControl,
} from "../components/native/index.ts";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import type { DocumentPdfStudyState } from "./useDocumentPdfStudy.ts";

export interface PdfPageRendererInput {
  readonly asset: DocumentAsset;
  readonly page: number;
  readonly zoomScale: number;
  readonly pageText: string;
  readonly annotations: readonly PdfAnnotation[];
  readonly extracting?: boolean | undefined;
  readonly onSelectExcerpt: (quote: string) => void;
}

export type MobilePdfPageRenderer = (input: PdfPageRendererInput) => React.ReactNode;

function resolveControlOpacity(enabled: boolean, pressed: boolean): number {
  if (!enabled) return 0.35;
  return pressed ? 0.72 : 1;
}

function DefaultSdkPdfPageSurface({
  asset,
  page,
  zoomScale,
  pageText,
  annotations,
  extracting = false,
  onSelectExcerpt,
}: PdfPageRendererInput): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const baseFontSize = Math.round(15 * zoomScale);
  const lineHeight = Math.round(baseFontSize * 1.55);
  const emptyStateTitle = extracting
    ? t("mobile.pdf.extractingEmptyState")
    : t("mobile.pdf.pageIndicator", {
        page,
        total: Math.max(1, asset.pageCount),
      });

  return (
    <View
      testID="doc-pdf-page-canvas"
      style={[
        styles.pageCard,
        {
          backgroundColor:
            theme.paperMode === MOBILE_PAPER_MODES.byKey.Sepia
              ? theme.colors.paper.background
              : theme.colors.surface,
          borderColor: theme.colors.surfaceRim,
          borderRadius: theme.radii.card,
        },
      ]}
    >
      <View style={styles.pageHeaderRow}>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[styles.filenameText, { color: theme.colors.mutedForeground }]}
        >
          {asset.filename ?? t("mobile.pdf.togglePdf")}
        </Text>
        {!extracting ? (
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.2}
            style={[styles.zoomBadge, theme.typography.tabularNums, { color: theme.colors.mutedForeground }]}
          >
            {`${Math.round(zoomScale * 100)}%`}
          </Text>
        ) : null}
      </View>

      {pageText.trim().length > 0 ? (
        <Pressable
          testID="doc-pdf-page-text-press"
          onPress={() => onSelectExcerpt(pageText.trim().slice(0, 180))}
        >
          <Text
            testID="doc-pdf-page-text"
            style={[
              styles.pageBodyText,
              {
                color: theme.colors.foreground,
                fontSize: baseFontSize,
                lineHeight,
              },
            ]}
          >
            {pageText}
          </Text>
        </Pressable>
      ) : (
        <MobileEmptyState compact title={emptyStateTitle} />
      )}

      {annotations.length > 0 ? (
        <View style={styles.annotationStack}>
          {annotations.map((ann) => {
            const swatch = theme.colors.highlights[ann.color] ?? theme.colors.highlights.amber;
            return (
              <View
                key={ann.id}
                testID={`doc-pdf-annotation-${ann.id}`}
                style={[
                  styles.annotationBadge,
                  {
                    backgroundColor: swatch.bg,
                    borderLeftColor: swatch.border,
                    borderRadius: theme.radii.control,
                  },
                ]}
              >
                <Text
                  maxFontSizeMultiplier={1.25}
                  style={[styles.annotationQuote, { color: theme.colors.foreground }]}
                >
                  {ann.quote}
                </Text>
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

/**
 * Top toggle (`PDF 原文 / 笔记大纲`) mounted strictly when the document owns a PDF asset.
 */
export function DocumentPdfStudyToggle({
  activeView,
  onChangeView,
}: {
  readonly activeView: MobilePdfStudyView;
  readonly onChangeView: (next: MobilePdfStudyView) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <View
      testID="doc-pdf-study-toggle"
      style={[
        styles.toggleBar,
        {
          paddingHorizontal: theme.spacing.screenX,
          borderBottomColor: theme.colors.hairline,
        },
      ]}
    >
      <MobileSegmentedControl
        value={activeView}
        options={[
          { value: MOBILE_PDF_STUDY_VIEWS.byKey.Pdf, label: t("mobile.pdf.togglePdf") },
          { value: MOBILE_PDF_STUDY_VIEWS.byKey.Outline, label: t("mobile.pdf.toggleOutline") },
        ]}
        onChange={onChangeView}
      />
    </View>
  );
}

export interface DocumentPdfStudyViewProps {
  readonly study: DocumentPdfStudyState;
  readonly renderPageSurface?: MobilePdfPageRenderer | undefined;
}

export function DocumentPdfStudyView({
  study,
  renderPageSurface,
}: DocumentPdfStudyViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const [highlightPopoverOpen, setHighlightPopoverOpen] = useState(false);
  const [selectedColor, setSelectedColor] = useState<HighlightColor>("amber");
  const [highlightQuote, setHighlightQuote] = useState("");

  useEffect(() => {
    const firstSentence = study.currentPageText.trim().split(/[\n。!?]/)[0]?.trim() ?? "";
    setHighlightQuote(firstSentence.slice(0, 180));
  }, [study.currentPage, study.currentPageText]);

  if (study.isError) {
    return (
      <MobileEmptyState
        variant="error"
        title={t("mobile.pdf.loadFailed")}
        actionLabel={t("mobile.common.retry")}
        onAction={study.refetchAsset}
      />
    );
  }

  if (!study.asset) {
    return <MobileEmptyState title={t("mobile.pdf.empty")} />;
  }

  const asset = study.asset;
  const isExtracting = asset.pageCount === 0 && (asset.extractedPages?.length ?? 0) === 0;
  const pageSurface = renderPageSurface ? (
    renderPageSurface({
      asset,
      page: study.currentPage,
      zoomScale: study.zoomScale,
      pageText: study.currentPageText,
      annotations: study.pageAnnotations,
      extracting: isExtracting,
      onSelectExcerpt: (quote) => {
        setHighlightQuote(quote);
        setHighlightPopoverOpen(true);
      },
    })
  ) : (
    <DefaultSdkPdfPageSurface
      asset={asset}
      page={study.currentPage}
      zoomScale={study.zoomScale}
      pageText={study.currentPageText}
      annotations={study.pageAnnotations}
      extracting={isExtracting}
      onSelectExcerpt={(quote) => {
        setHighlightQuote(quote);
        setHighlightPopoverOpen(true);
      }}
    />
  );

  const isDistilling = study.distillingPage === study.currentPage;
  const hasDistillError = study.distillErrorPage === study.currentPage && !isDistilling;

  const handleConfirmHighlight = (): void => {
    void study
      .createHighlight({ quote: highlightQuote, color: selectedColor })
      .then((ok) => {
        if (ok) setHighlightPopoverOpen(false);
      })
      .catch(() => undefined);
  };

  return (
    <View testID="doc-pdf-study-view" style={styles.container}>
      {isExtracting ? (
        <View
          testID="doc-pdf-extracting-banner"
          style={[
            styles.extractingBanner,
            {
              backgroundColor: theme.colors.actionTintSubtle,
              borderColor: theme.colors.surfaceRim,
              borderRadius: theme.radii.control,
              marginLeft: Math.max(insets.left, theme.spacing.screenX),
              marginRight: Math.max(insets.right, theme.spacing.screenX),
            },
          ]}
        >
          <View
            style={[
              styles.extractingBannerAccent,
              { backgroundColor: theme.colors.actionTint },
            ]}
          />
          <Text
            maxFontSizeMultiplier={1.25}
            style={[styles.extractingBannerText, { color: theme.colors.foreground }]}
          >
            {t("mobile.pdf.extractingBanner")}
          </Text>
        </View>
      ) : null}
      <View
        style={[
          styles.toolbar,
          {
            borderBottomColor: theme.colors.hairline,
            backgroundColor: theme.colors.canvas,
            paddingLeft: Math.max(insets.left, theme.spacing.screenX),
            paddingRight: Math.max(insets.right, theme.spacing.screenX),
          },
        ]}
      >
        <View style={styles.toolbarGroup}>
          <Pressable
            testID="doc-pdf-prev-page-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.pdf.prevPage")}
            disabled={!study.canPrevPage}
            hitSlop={4}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              study.prevPage();
            }}
            style={({ pressed }) => [
              styles.iconBtn,
              { opacity: resolveControlOpacity(study.canPrevPage, pressed) },
            ]}
          >
            <AltArrowLeftIcon size={18} color={theme.colors.foreground} />
          </Pressable>

          {isExtracting ? (
            <View
              testID="doc-pdf-extracting-chip"
              style={[
                styles.extractingChip,
                {
                  backgroundColor: theme.colors.actionTintSubtle,
                  borderRadius: theme.radii.control,
                },
              ]}
            >
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.2}
                style={[styles.pageLabel, { color: theme.colors.actionTint }]}
              >
                {t("mobile.pdf.extractingChip")}
              </Text>
            </View>
          ) : (
            <Text
              testID="doc-pdf-page-indicator"
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
              style={[styles.pageLabel, theme.typography.tabularNums, { color: theme.colors.foreground }]}
            >
              {t("mobile.pdf.pageIndicator", { page: study.currentPage, total: study.pageCount })}
            </Text>
          )}

          <Pressable
            testID="doc-pdf-next-page-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.pdf.nextPage")}
            disabled={!study.canNextPage}
            hitSlop={4}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              study.nextPage();
            }}
            style={({ pressed }) => [
              styles.iconBtn,
              { opacity: resolveControlOpacity(study.canNextPage, pressed) },
            ]}
          >
            <AltArrowRightIcon size={18} color={theme.colors.foreground} />
          </Pressable>
        </View>

        <View style={styles.toolbarGroup}>
          <Pressable
            testID="doc-pdf-zoom-out-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.pdf.zoomOut")}
            disabled={!study.canZoomOut}
            hitSlop={6}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              study.zoomOut();
            }}
            style={({ pressed }) => [
              styles.zoomBtn,
              {
                borderColor: theme.colors.surfaceRim,
                borderRadius: theme.radii.control,
                opacity: resolveControlOpacity(study.canZoomOut, pressed),
              },
            ]}
          >
            <MinusIcon size={16} color={theme.colors.foreground} />
          </Pressable>

          <Text
            testID="doc-pdf-zoom-label"
            numberOfLines={1}
            maxFontSizeMultiplier={1.15}
            style={[styles.zoomText, theme.typography.tabularNums, { color: theme.colors.mutedForeground }]}
          >
            {`${Math.round(study.zoomScale * 100)}%`}
          </Text>

          <Pressable
            testID="doc-pdf-zoom-in-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.pdf.zoomIn")}
            disabled={!study.canZoomIn}
            hitSlop={6}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              study.zoomIn();
            }}
            style={({ pressed }) => [
              styles.zoomBtn,
              {
                borderColor: theme.colors.surfaceRim,
                borderRadius: theme.radii.control,
                opacity: resolveControlOpacity(study.canZoomIn, pressed),
              },
            ]}
          >
            <Text style={[styles.zoomGlyph, { color: theme.colors.foreground }]}>+</Text>
          </Pressable>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingLeft: Math.max(insets.left, theme.spacing.screenX),
            paddingRight: Math.max(insets.right, theme.spacing.screenX),
            paddingBottom: Math.max(insets.bottom, 16) + 72,
          },
        ]}
      >
        {pageSurface}

        {hasDistillError ? (
          <View
            testID="doc-pdf-distill-error-banner"
            style={[
              styles.distillErrorBanner,
              {
                backgroundColor: theme.colors.warningSubtle,
                borderColor: theme.colors.warning,
                borderRadius: theme.radii.control,
              },
            ]}
          >
            <Text
              maxFontSizeMultiplier={1.2}
              style={[styles.distillErrorText, { color: theme.colors.foreground }]}
            >
              {t("mobile.pdf.distillFailed")}
            </Text>
            <MobileButton
              testID="doc-pdf-distill-retry-btn"
              variant="secondary"
              size="sm"
              label={t("mobile.common.retry")}
              onPress={() => void study.distillCurrentPage()}
            />
          </View>
        ) : null}

        {highlightPopoverOpen ? (
          <View
            testID="doc-pdf-highlight-popover"
            style={[
              styles.popoverCard,
              {
                backgroundColor: theme.colors.subtleSurface,
                borderColor: theme.colors.surfaceRim,
                borderRadius: theme.radii.card,
              },
            ]}
          >
            <Text
              maxFontSizeMultiplier={1.2}
              style={[styles.popoverTitle, { color: theme.colors.foreground }]}
            >
              {t("mobile.pdf.highlightTitle")}
            </Text>
            <View style={styles.swatchRow}>
              {HIGHLIGHT_COLORS.values.map((color) => {
                const swatch = theme.colors.highlights[color];
                const selected = selectedColor === color;
                return (
                  <Pressable
                    key={color}
                    testID={`doc-pdf-highlight-color-${color}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    hitSlop={6}
                    onPress={() => setSelectedColor(color)}
                    style={[
                      styles.swatchBtn,
                      {
                        backgroundColor: swatch.bg,
                        borderColor: selected ? swatch.border : theme.colors.hairline,
                        borderWidth: selected ? 2 : StyleSheet.hairlineWidth,
                      },
                    ]}
                  />
                );
              })}
            </View>
            <MobileInput
              testID="doc-pdf-highlight-quote-input"
              value={highlightQuote}
              onChangeText={setHighlightQuote}
              placeholder={t("mobile.pdf.highlightAction")}
              multiline
            />
            <MobileButton
              testID="doc-pdf-highlight-confirm-btn"
              variant="primary"
              size="md"
              fullWidth
              loading={study.creatingAnnotation}
              disabled={!highlightQuote.trim()}
              label={t("mobile.pdf.highlightAction")}
              onPress={handleConfirmHighlight}
            />
          </View>
        ) : null}

        {study.pageAnnotations.length > 0 ? (
          <View style={styles.annotationsManageList}>
            {study.pageAnnotations.map((ann) => (
              <View
                key={`manage-${ann.id}`}
                style={[
                  styles.annotationManageRow,
                  {
                    backgroundColor: theme.colors.subtleSurface,
                    borderColor: theme.colors.hairline,
                    borderRadius: theme.radii.control,
                  },
                ]}
              >
                <Text
                  numberOfLines={2}
                  style={[styles.annotationManageQuote, { color: theme.colors.foreground }]}
                >
                  {ann.quote}
                </Text>
                <Pressable
                  testID={`doc-pdf-annotation-delete-${ann.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={t("mobile.pdf.clearHighlight")}
                  disabled={study.deletingAnnotationId === ann.id}
                  hitSlop={4}
                  onPress={() => void study.deleteHighlight(ann.id)}
                  style={styles.deleteAnnotationBtn}
                >
                  <TrashBinMinimalisticIcon size={17} color={theme.colors.destructive} />
                </Pressable>
              </View>
            ))}
          </View>
        ) : null}
      </ScrollView>

      <View
        style={[
          styles.bottomBar,
          {
            backgroundColor: theme.colors.canvas,
            borderTopColor: theme.colors.hairline,
            paddingLeft: Math.max(insets.left, theme.spacing.screenX),
            paddingRight: Math.max(insets.right, theme.spacing.screenX),
            paddingBottom: Math.max(insets.bottom, 10),
          },
        ]}
      >
        <MobileButton
          testID="doc-pdf-highlight-trigger-btn"
          variant="secondary"
          size="md"
          disabled={isExtracting}
          style={styles.bottomBarBtn}
          label={t("mobile.pdf.highlightAction")}
          icon={
            <HighlighterIcon
              size={17}
              color={isExtracting ? theme.colors.mutedForeground : theme.colors.actionTint}
            />
          }
          onPress={() => setHighlightPopoverOpen((prev) => !prev)}
        />
        <MobileButton
          testID="doc-pdf-distill-btn"
          variant={isExtracting ? "secondary" : "primary"}
          size="md"
          disabled={isExtracting}
          loading={isDistilling}
          style={styles.bottomBarBtn}
          accessibilityHint={isExtracting ? t("mobile.pdf.extractingBanner") : undefined}
          label={isDistilling ? t("mobile.pdf.distilling") : t("mobile.pdf.distillPage")}
          icon={
            <StarsMinimalisticIcon
              size={17}
              color={isExtracting ? theme.colors.mutedForeground : theme.colors.actionTintOnSolid}
            />
          }
          onPress={() => void study.distillCurrentPage()}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  toggleBar: { paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  container: { flex: 1 },
  extractingBanner: {
    marginTop: 8,
    flexDirection: "row",
    alignItems: "stretch",
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
  },
  extractingBannerAccent: {
    width: 3,
  },
  extractingBannerText: {
    flex: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "500",
  },
  extractingChip: { paddingHorizontal: 8, paddingVertical: 3 },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  toolbarGroup: { flexDirection: "row", alignItems: "center", gap: 6 },
  iconBtn: { minWidth: 36, minHeight: 36, alignItems: "center", justifyContent: "center" },
  pageLabel: { fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
  zoomBtn: {
    minWidth: 32,
    minHeight: 32,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  zoomGlyph: { fontSize: 16, lineHeight: 20, fontWeight: "600" },
  zoomText: { fontSize: 12.5, lineHeight: 16, minWidth: 42, textAlign: "center" },
  scrollContent: { paddingTop: 14, gap: 14 },
  pageCard: { padding: 16, borderWidth: StyleSheet.hairlineWidth, gap: 12 },
  pageHeaderRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  filenameText: { fontSize: 12.5, lineHeight: 17, fontWeight: "600", flex: 1 },
  zoomBadge: { fontSize: 12, lineHeight: 16 },
  pageBodyText: { fontWeight: "400" },
  annotationStack: { gap: 8, paddingTop: 6 },
  annotationBadge: { borderLeftWidth: 3, paddingHorizontal: 10, paddingVertical: 8 },
  annotationQuote: { fontSize: 13.5, lineHeight: 19 },
  popoverCard: { padding: 12, borderWidth: StyleSheet.hairlineWidth, gap: 10 },
  popoverTitle: { fontSize: 14, lineHeight: 19, fontWeight: "600" },
  swatchRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  swatchBtn: { width: 32, height: 32, borderRadius: 16 },
  annotationsManageList: { gap: 8 },
  annotationManageRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  annotationManageQuote: { flex: 1, fontSize: 13.5, lineHeight: 18 },
  deleteAnnotationBtn: { minWidth: 36, minHeight: 36, alignItems: "center", justifyContent: "center" },
  bottomBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  bottomBarBtn: {
    flex: 1,
  },
  distillErrorBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  distillErrorText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "500",
  },
});

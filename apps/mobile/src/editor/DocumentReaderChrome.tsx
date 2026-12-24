import type { DocumentKind, Space, SpaceId } from "@inkade/core";
import { MOBILE_PAPER_MODES } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { AltArrowLeftIcon } from "@solar-icons/react-native/linear/alt-arrow-left";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { MenuDotsIcon } from "@solar-icons/react-native/linear/menu-dots";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  MOBILE_NATIVE_I18N_KEYS,
  NativeGlassGroup,
  NativeGlassSurface,
  NativeRichText,
  resolveCompactHitSlop,
  resolveMobileHeaderTopPadding,
  resolveMobileTouchTarget,
  resolveVisibleHeaderSyncStatus,
  useTopSafeAreaConsumed,
  type MobileHeaderSyncStatus,
  type MobileVisibleHeaderSyncStatus,
} from "../components/native/index.ts";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../theme/tokens.ts";
import type { MobileTheme } from "../theme/tokens.ts";
import { DocumentTaskRingBadge } from "./DocumentTaskRingBadge.tsx";
import { DOCUMENT_KINDS } from "@inkade/core";

export {
  DocumentReaderFloatingBar,
  type DocumentReaderFloatingBarProps,
} from "./DocumentReaderFloatingBar.tsx";

export interface DocumentReadHeaderProps {
  readonly title?: string | undefined;
  readonly syncStatus?: MobileHeaderSyncStatus | undefined;
  readonly syncLabel?: string | undefined;
  readonly findOpen?: boolean | undefined;
  readonly completedTasks: number;
  readonly totalTasks: number;
  readonly onBack: () => void;
  readonly onPressTaskRing: () => void;
  readonly onOpenFind: () => void;
  readonly onEnterEdit: () => void;
  readonly onOpenMore?: (() => void) | undefined;
}

function resolveReadSyncDotColor(
  theme: MobileTheme,
  status: MobileVisibleHeaderSyncStatus,
): string {
  switch (status) {
    case "syncing":
      return theme.colors.info;
    case "offline":
      return theme.colors.warning;
    case "conflicts":
      return theme.colors.destructive;
  }
}

function resolveReaderSurfaceBg(theme: MobileTheme): string {
  return theme.paperMode === MOBILE_PAPER_MODES.byKey.Sepia
    ? theme.colors.paper.background
    : theme.colors.canvas;
}

function ReadHeaderActionCapsule({
  findOpen,
  iconPressScale,
  textPressScale,
  pressedTint,
  onOpenFind,
  onEnterEdit,
  onOpenMore,
}: {
  readonly findOpen: boolean;
  readonly iconPressScale: number;
  readonly textPressScale: number;
  readonly pressedTint: string;
  readonly onOpenFind: () => void;
  readonly onEnterEdit: () => void;
  readonly onOpenMore?: (() => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  return (
    <NativeGlassSurface borderRadius={23} interactive style={styles.readActionCapsule}>
      <Pressable
        testID="doc-header-find-btn"
        accessibilityRole="button"
        accessibilityLabel={t("mobile.doc.findInDoc")}
        accessibilityState={{ selected: findOpen }}
        hitSlop={{ top: 4, bottom: 4, left: 4, right: 2 }}
        onPress={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          onOpenFind();
        }}
        style={({ pressed }) => {
          let bgColor = "transparent";
          if (pressed) bgColor = pressedTint;
          else if (findOpen) bgColor = theme.colors.actionTintSubtle;
          return [
            styles.readCapsuleIconBtn,
            { backgroundColor: bgColor, transform: [{ scale: pressed ? iconPressScale : 1 }] },
          ];
        }}
      >
        <MagnifierIcon
          size={19}
          color={findOpen ? theme.colors.actionTint : theme.colors.statusIconForeground}
        />
      </Pressable>

      <View
        pointerEvents="none"
        style={[styles.capsuleDivider, { backgroundColor: theme.colors.surfaceRim }]}
      />

      <Pressable
        testID="doc-header-edit-btn"
        accessibilityRole="button"
        accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.common.edit)}
        hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
        onPress={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          onEnterEdit();
        }}
        style={({ pressed }) => [
          styles.readCapsuleEditBtn,
          pressed
            ? { backgroundColor: pressedTint, transform: [{ scale: textPressScale }] }
            : undefined,
        ]}
      >
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[styles.readEditText, { color: theme.colors.actionTint }]}
        >
          {t(MOBILE_NATIVE_I18N_KEYS.common.edit)}
        </Text>
      </Pressable>

      {onOpenMore ? (
        <>
          <View
            pointerEvents="none"
            style={[styles.capsuleDivider, { backgroundColor: theme.colors.surfaceRim }]}
          />
          <Pressable
            testID="doc-header-more-capsule-btn"
            accessibilityRole="button"
            accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.common.moreActions)}
            hitSlop={{ top: 4, bottom: 4, left: 2, right: 4 }}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              onOpenMore();
            }}
            style={({ pressed }) => [
              styles.readCapsuleIconBtn,
              pressed
                ? { backgroundColor: pressedTint, transform: [{ scale: iconPressScale }] }
                : undefined,
            ]}
          >
            <MenuDotsIcon size={18} color={theme.colors.statusIconForeground} />
          </Pressable>
        </>
      ) : null}
    </NativeGlassSurface>
  );
}

export function DocumentReadHeader({
  syncStatus,
  syncLabel,
  findOpen = false,
  completedTasks,
  totalTasks,
  onBack,
  onPressTaskRing,
  onOpenFind,
  onEnterEdit,
  onOpenMore,
}: DocumentReadHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const topSafeAreaConsumed = useTopSafeAreaConsumed();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const topPadding = resolveMobileHeaderTopPadding({
    includeTopInset: true,
    topSafeAreaConsumed,
    insetTop: insets.top,
  });
  const visibleSyncStatus = resolveVisibleHeaderSyncStatus(syncStatus);
  const surfaceBg = resolveReaderSurfaceBg(theme);
  const iconPressScale = theme.effectiveReducedMotion ? 1 : 0.94;
  const textPressScale = theme.effectiveReducedMotion ? 1 : 0.97;
  const pressedTint = theme.isDark ? "rgba(255, 255, 255, 0.08)" : "rgba(15, 23, 42, 0.06)";

  return (
    <View
      testID="doc-read-header"
      style={[
        styles.readHeader,
        {
          paddingTop: topPadding,
          paddingLeft: Math.max(insets.left, theme.spacing.screenX),
          paddingRight: Math.max(insets.right, theme.spacing.screenX),
          backgroundColor: surfaceBg,
        },
      ]}
    >
      <View style={styles.readHeaderRow}>
        <Pressable
          testID="doc-header-back-btn"
          accessibilityRole="button"
          accessibilityLabel={t("mobile.common.back")}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onBack();
          }}
          style={({ pressed }) => [
            styles.readBackTouchWrap,
            insets.left > 0 ? styles.readBackTouchWrapInset : undefined,
            pressed ? { opacity: 0.82, transform: [{ scale: iconPressScale }] } : undefined,
          ]}
        >
          <NativeGlassSurface borderRadius={20} interactive style={styles.readBackCapsule}>
            <AltArrowLeftIcon size={20} color={theme.colors.foreground} />
          </NativeGlassSurface>
        </Pressable>

        <View style={styles.readSyncSlot}>
          {visibleSyncStatus && syncLabel ? (
            <View style={styles.readSyncRow}>
              <View
                style={[
                  styles.readSyncDot,
                  { backgroundColor: resolveReadSyncDotColor(theme, visibleSyncStatus) },
                ]}
              />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                style={[styles.readSyncText, { color: theme.colors.mutedForeground }]}
              >
                {syncLabel}
              </Text>
            </View>
          ) : null}
        </View>

        <NativeGlassGroup spacing={6} style={styles.readActionsGroup}>
          <DocumentTaskRingBadge
            completed={completedTasks}
            total={totalTasks}
            onPress={onPressTaskRing}
          />
          <ReadHeaderActionCapsule
            findOpen={findOpen}
            iconPressScale={iconPressScale}
            textPressScale={textPressScale}
            pressedTint={pressedTint}
            onOpenFind={onOpenFind}
            onEnterEdit={onEnterEdit}
            onOpenMore={onOpenMore}
          />
        </NativeGlassGroup>
      </View>
    </View>
  );
}

export interface DocumentQuickViewCardProps {
  readonly summary: string;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}

/**
 * Borderless single-line collapsible AI Quick View disclosure strip sitting directly on paper.
 */
export function DocumentQuickViewCard({
  summary,
  expanded,
  onToggle,
}: DocumentQuickViewCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const surfaceBg = resolveReaderSurfaceBg(theme);
  const collapsedPreview = summary.replace(/\s+/g, " ").trim();
  const padLeft = Math.max(insets.left, theme.spacing.screenX);
  const padRight = Math.max(insets.right, theme.spacing.screenX);

  return (
    <View
      testID="doc-ai-quickview"
      style={[
        styles.quickViewStrip,
        { backgroundColor: surfaceBg, borderBottomColor: theme.colors.hairline },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.doc.aiQuickView)}
        accessibilityState={{ expanded }}
        onPress={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          onToggle();
        }}
        style={({ pressed }) => [
          styles.quickViewHeader,
          {
            paddingLeft: padLeft,
            paddingRight: padRight,
            backgroundColor: pressed ? theme.colors.subtleSurface : "transparent",
          },
        ]}
      >
        {expanded ? (
          <AltArrowDownIcon size={14} color={theme.colors.statusIconForeground} />
        ) : (
          <AltArrowRightIcon size={14} color={theme.colors.statusIconForeground} />
        )}
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[styles.quickViewTitle, { color: theme.colors.mutedForeground }]}
        >
          {t(MOBILE_NATIVE_I18N_KEYS.doc.aiQuickView)}
        </Text>
        {!expanded && collapsedPreview.length > 0 ? (
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.15}
            style={[styles.quickViewPreview, { color: theme.colors.mutedForeground }]}
          >
            {collapsedPreview}
          </Text>
        ) : null}
      </Pressable>

      {expanded ? (
        <View
          style={[
            styles.quickViewBody,
            {
              marginLeft: padLeft,
              marginRight: padRight,
              backgroundColor: theme.colors.subtleSurface,
              borderColor: theme.colors.surfaceRim,
              borderWidth: StyleSheet.hairlineWidth,
              borderRadius: theme.radii.control,
            },
          ]}
        >
          <NativeRichText markdown={summary} usePaperPalette={false} />
        </View>
      ) : null}
    </View>
  );
}

export interface DocumentMetadataStripProps {
  readonly title?: string | undefined;
  readonly space: Space | null;
  readonly kind: DocumentKind;
  readonly tagCount: number;
  readonly onPress: () => void;
  readonly onPressSpace?: ((spaceId: SpaceId) => void) | undefined;
}

function resolveMetadataKindLabelKey(
  kind: DocumentKind,
):
  | typeof MOBILE_NATIVE_I18N_KEYS.library.kindArticle
  | typeof MOBILE_NATIVE_I18N_KEYS.library.kindOutline
  | typeof MOBILE_NATIVE_I18N_KEYS.library.kindClip {
  switch (kind) {
    case DOCUMENT_KINDS.byKey.Article:
      return MOBILE_NATIVE_I18N_KEYS.library.kindArticle;
    case DOCUMENT_KINDS.byKey.Outline:
      return MOBILE_NATIVE_I18N_KEYS.library.kindOutline;
    case DOCUMENT_KINDS.byKey.Clip:
      return MOBILE_NATIVE_I18N_KEYS.library.kindClip;
  }
}

/**
 * Borderless single-line Read Mode metadata pill beneath the read header: the owning space's
 * color dot + name, then a compact tag-count (or document-kind) summary. Tapping it is the fast
 * path into the unified document info sheet's `stats` tab.
 */
export function DocumentMetadataStrip({
  title,
  space,
  kind,
  tagCount,
  onPress,
  onPressSpace,
}: DocumentMetadataStripProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const surfaceBg = resolveReaderSurfaceBg(theme);
  const summary =
    tagCount > 0
      ? t(MOBILE_NATIVE_I18N_KEYS.doc.metaStripTagsCount, { count: tagCount })
      : t(resolveMetadataKindLabelKey(kind));
  const cleanTitle = title?.trim();
  const minTouch = resolveMobileTouchTarget(theme);
  const spaceHitSlop = resolveCompactHitSlop(22, minTouch, 8);
  const metaPillHitSlop = resolveCompactHitSlop(30, minTouch, 6);
  const padLeft = Math.max(insets.left, theme.spacing.screenX);
  const padRight = Math.max(insets.right, theme.spacing.screenX);

  return (
    <View
      testID="doc-meta-strip"
      style={[
        styles.metaStrip,
        { backgroundColor: surfaceBg, borderBottomColor: theme.colors.hairline },
      ]}
    >
      {cleanTitle ? (
        <Text
          testID="doc-body-title-h1"
          accessibilityRole="header"
          numberOfLines={3}
          maxFontSizeMultiplier={1.35}
          style={[
            styles.bodyTitleH1,
            { paddingLeft: padLeft, paddingRight: padRight, color: theme.colors.foreground },
          ]}
        >
          {cleanTitle}
        </Text>
      ) : null}
      <View style={[styles.metaRow, { paddingLeft: padLeft, paddingRight: padRight }]}>
        {space ? (
          <>
            <Pressable
              testID="doc-space-breadcrumb"
              accessibilityRole="button"
              accessibilityLabel={`${t("mobile.projects.spaceBreadcrumb")}: ${space.name}`}
              hitSlop={spaceHitSlop}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                if (onPressSpace) {
                  onPressSpace(space.id);
                  return;
                }
                onPress();
              }}
              style={({ pressed }) => [
                styles.metaSpaceChip,
                pressed ? { opacity: 0.72 } : undefined,
              ]}
            >
              <View
                testID="doc-meta-space-dot"
                style={[
                  styles.metaSpaceDot,
                  { backgroundColor: resolveSpaceColor(space.color) },
                ]}
              />
              <Text
                testID="doc-meta-space-name"
                numberOfLines={1}
                maxFontSizeMultiplier={1.2}
                style={[styles.metaSpaceName, { color: theme.colors.foreground }]}
              >
                {space.name}
              </Text>
              <AltArrowRightIcon size={12} color={theme.colors.recessedForeground} />
            </Pressable>
            <View
              style={[styles.metaDivider, { backgroundColor: theme.colors.surfaceRim }]}
            />
          </>
        ) : null}
        <Pressable
          testID="doc-meta-pill"
          accessibilityRole="button"
          accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.doc.metaStripA11y)}
          hitSlop={metaPillHitSlop}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onPress();
          }}
          style={({ pressed }) => [
            styles.metaPill,
            {
              backgroundColor: pressed ? theme.colors.subtleSurface : "transparent",
            },
          ]}
        >
          <Text
            testID="doc-meta-summary"
            numberOfLines={1}
            maxFontSizeMultiplier={1.2}
            style={[styles.metaSummary, { color: theme.colors.mutedForeground }]}
          >
            {summary}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  readHeader: { paddingBottom: 8 },
  readHeaderRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  readBackTouchWrap: {
    width: 48,
    height: 48,
    marginLeft: -4,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  readBackTouchWrapInset: {
    marginLeft: 0,
  },
  readBackCapsule: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  readSyncSlot: { flex: 1, minWidth: 0, justifyContent: "center" },
  readSyncRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  bodyTitleH1: {
    fontSize: 25,
    lineHeight: 32,
    fontWeight: "700",
    letterSpacing: -0.4,
    paddingTop: 4,
    paddingBottom: 4,
  },
  readSyncDot: { width: 7, height: 7, borderRadius: 3.5 },
  readSyncText: { fontSize: 13, lineHeight: 18, flexShrink: 1 },
  readActionsGroup: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 },
  readActionCapsule: { height: 46, flexDirection: "row", alignItems: "center", justifyContent: "center" },
  readCapsuleIconBtn: { width: 46, height: 46, alignItems: "center", justifyContent: "center" },
  capsuleDivider: { width: StyleSheet.hairlineWidth, height: 16 },
  readCapsuleEditBtn: { minWidth: 46, height: 46, paddingHorizontal: 13, alignItems: "center", justifyContent: "center" },
  readEditText: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  quickViewStrip: { borderBottomWidth: StyleSheet.hairlineWidth },
  quickViewHeader: { minHeight: 44, paddingVertical: 10, flexDirection: "row", alignItems: "center", gap: 7 },
  quickViewTitle: { fontSize: 13.5, lineHeight: 18, fontWeight: "600", flexShrink: 0 },
  quickViewPreview: { flex: 1, fontSize: 13, lineHeight: 18, opacity: 0.85 },
  quickViewBody: { marginBottom: 10, paddingHorizontal: 14, paddingVertical: 10 },
  metaStrip: { borderBottomWidth: StyleSheet.hairlineWidth },
  metaRow: { height: 30, flexDirection: "row", alignItems: "center", gap: 6 },
  metaSpaceChip: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
  metaPill: { minWidth: 36, height: 30, flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 },
  metaSpaceDot: { width: 8, height: 8, borderRadius: 4, flexShrink: 0 },
  metaSpaceName: { fontSize: 12.5, lineHeight: 17, fontWeight: "600", flexShrink: 1 },
  metaDivider: { width: StyleSheet.hairlineWidth, height: 11, flexShrink: 0 },
  metaSummary: { fontSize: 12.5, lineHeight: 17, fontWeight: "500", flexShrink: 0 },
});

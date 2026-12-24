import { MOBILE_PAPER_MODES } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { ChatRoundQuoteIcon } from "@solar-icons/react-native/linear/chat-round-quote";
import { ListIcon } from "@solar-icons/react-native/linear/list";
import { MenuDotsIcon } from "@solar-icons/react-native/linear/menu-dots";
import React from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  MOBILE_NATIVE_I18N_KEYS,
  NativeGlassSurface,
  SCROLL_EDGE_MASK_HEIGHT,
  ScrollEdgeMask,
} from "../components/native/index.ts";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";

export interface DocumentReaderFloatingBarProps {
  readonly visible: boolean;
  readonly annotationsCount: number;
  readonly progress?: number | undefined;
  readonly onOpenToc: () => void;
  readonly onOpenRelations: () => void;
  readonly onOpenTypography: () => void;
  readonly onOpenMore: () => void;
}

function ReaderDockButton({
  testID,
  accessibilityLabel,
  buttonStyle,
  btnRadius,
  pressedTint,
  pressScale,
  hitSlop,
  onPress,
  children,
}: {
  readonly testID: string;
  readonly accessibilityLabel: string;
  readonly buttonStyle: StyleProp<ViewStyle>;
  readonly btnRadius: number;
  readonly pressedTint: string;
  readonly pressScale: number;
  readonly hitSlop?: number | undefined;
  readonly onPress: () => void;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      hitSlop={hitSlop}
      onPress={() => {
        void triggerSelectionHaptic(hapticsEnabled);
        onPress();
      }}
      style={({ pressed }) => [
        buttonStyle,
        { borderRadius: btnRadius },
        pressed
          ? { backgroundColor: pressedTint, transform: [{ scale: pressScale }] }
          : undefined,
      ]}
    >
      {children}
    </Pressable>
  );
}

function ReaderFloatingBarButtons({
  annotationsCount,
  btnRadius,
  pressedTint,
  pressScale,
  onOpenToc,
  onOpenRelations,
  onOpenTypography,
  onOpenMore,
}: {
  readonly annotationsCount: number;
  readonly btnRadius: number;
  readonly pressedTint: string;
  readonly pressScale: number;
  readonly onOpenToc: () => void;
  readonly onOpenRelations: () => void;
  readonly onOpenTypography: () => void;
  readonly onOpenMore: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const formattedCount = annotationsCount > 99 ? "99+" : String(annotationsCount);

  return (
    <NativeGlassSurface
      testID="doc-reader-floating-bar"
      borderRadius={26}
      strong
      style={styles.floatingDockCapsule}
    >
      <ReaderDockButton
        testID="doc-reader-toc-btn"
        accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.doc.tocTitle)}
        buttonStyle={[styles.dockBtn, styles.dockBtnCompact]}
        btnRadius={btnRadius}
        pressedTint={pressedTint}
        pressScale={pressScale}
        onPress={onOpenToc}
      >
        <ListIcon size={18} color={theme.colors.statusIconForeground} />
        <Text numberOfLines={1} maxFontSizeMultiplier={1.15} style={[styles.dockLabel, { color: theme.colors.foreground }]}>
          {t(MOBILE_NATIVE_I18N_KEYS.doc.tocTitle)}
        </Text>
      </ReaderDockButton>

      <ReaderDockButton
        testID="doc-reader-typography-btn"
        accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.doc.typographyTitle)}
        buttonStyle={[styles.dockBtn, styles.dockBtnWide]}
        btnRadius={btnRadius}
        pressedTint={pressedTint}
        pressScale={pressScale}
        onPress={onOpenTypography}
      >
        <Text maxFontSizeMultiplier={1.15} style={[styles.aaGlyph, { color: theme.colors.statusIconForeground }]}>
          {t("mobile.doc.typographyGlyph")}
        </Text>
        <Text numberOfLines={1} maxFontSizeMultiplier={1.15} style={[styles.dockLabel, { color: theme.colors.foreground }]}>
          {t(MOBILE_NATIVE_I18N_KEYS.doc.typographyTitle)}
        </Text>
      </ReaderDockButton>

      <ReaderDockButton
        testID="doc-reader-relations-btn"
        accessibilityLabel={t("mobile.doc.relationsTitle")}
        buttonStyle={[styles.dockBtn, styles.dockBtnRelations]}
        btnRadius={btnRadius}
        pressedTint={pressedTint}
        pressScale={pressScale}
        onPress={onOpenRelations}
      >
        <ChatRoundQuoteIcon size={18} color={theme.colors.statusIconForeground} />
        <Text numberOfLines={1} maxFontSizeMultiplier={1.15} style={[styles.dockLabel, { color: theme.colors.foreground }]}>
          {t(MOBILE_NATIVE_I18N_KEYS.doc.annotationsTab)}
        </Text>
        {annotationsCount > 0 ? (
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.15}
            style={[styles.inlineCountText, theme.typography.tabularNums, { color: theme.colors.actionTint }]}
          >
            {formattedCount}
          </Text>
        ) : null}
      </ReaderDockButton>

      <ReaderDockButton
        testID="doc-header-more-btn"
        accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.common.moreActions)}
        buttonStyle={styles.dockMoreBtn}
        btnRadius={btnRadius}
        pressedTint={pressedTint}
        pressScale={pressScale}
        hitSlop={4}
        onPress={onOpenMore}
      >
        <MenuDotsIcon size={19} color={theme.colors.statusIconForeground} />
      </ReaderDockButton>
    </NativeGlassSurface>
  );
}

/**
 * Floating native glass bottom reader capsule sitting above the live canvas with honest inline
 * annotations count (zero overlapping corner badge) and zero duplicate Edit button.
 */
export function DocumentReaderFloatingBar({
  visible,
  annotationsCount,
  progress = 0,
  onOpenToc,
  onOpenRelations,
  onOpenTypography,
  onOpenMore,
}: DocumentReaderFloatingBarProps): React.ReactElement | null {
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();

  if (!visible) return null;

  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;
  const pressedTint = theme.isDark ? "rgba(255, 255, 255, 0.09)" : "rgba(15, 23, 42, 0.06)";
  const btnRadius = 21;
  const surfaceBg =
    theme.paperMode === MOBILE_PAPER_MODES.byKey.Sepia
      ? theme.colors.paper.background
      : theme.colors.canvas;
  const clampedProgress = Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0;

  return (
    <View pointerEvents="box-none" style={styles.floatingDockRoot}>
      <View
        pointerEvents="none"
        testID="doc-reader-scroll-edge-wrap"
        style={styles.bottomEdgeMaskWrap}
      >
        <ScrollEdgeMask
          edge="bottom"
          height={SCROLL_EDGE_MASK_HEIGHT}
          color={surfaceBg}
        />
      </View>
      <View
        pointerEvents="none"
        testID="doc-reading-progress-track"
        style={[styles.progressTrack, { backgroundColor: theme.colors.hairline }]}
      >
        <View
          testID="doc-reading-progress-fill"
          style={[
            styles.progressFill,
            {
              width: `${Math.round(clampedProgress * 1000) / 10}%`,
              backgroundColor: theme.colors.actionTint,
            },
          ]}
        />
      </View>
      <View
        pointerEvents="box-none"
        testID="doc-reader-dock-wrap"
        style={[
          styles.floatingDockWrap,
          {
            backgroundColor: surfaceBg,
            paddingLeft: Math.max(insets.left, 14),
            paddingRight: Math.max(insets.right, 14),
            paddingBottom: Math.max(insets.bottom, 10) + 6,
          },
        ]}
      >
        <ReaderFloatingBarButtons
          annotationsCount={annotationsCount}
          btnRadius={btnRadius}
          pressedTint={pressedTint}
          pressScale={pressScale}
          onOpenToc={onOpenToc}
          onOpenRelations={onOpenRelations}
          onOpenTypography={onOpenTypography}
          onOpenMore={onOpenMore}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  floatingDockRoot: { width: "100%", position: "relative" },
  progressTrack: { width: "100%", height: 1.5, overflow: "hidden" },
  progressFill: { height: 1.5 },
  bottomEdgeMaskWrap: { width: "100%" },
  floatingDockWrap: { width: "100%", paddingTop: 4, alignItems: "center" },
  floatingDockCapsule: {
    width: "100%",
    maxWidth: 460,
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 5,
    paddingVertical: 3,
    gap: 2,
  },
  dockBtn: {
    minWidth: 44,
    minHeight: 46,
    paddingHorizontal: 6,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  dockBtnCompact: { flex: 0.9 },
  dockBtnWide: { flex: 1.2 },
  dockBtnRelations: { flex: 1.15 },
  dockMoreBtn: { width: 46, minHeight: 46, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  dockLabel: { fontSize: 13, lineHeight: 17, fontWeight: "500" },
  inlineCountText: { fontSize: 13, lineHeight: 17, fontWeight: "600" },
  aaGlyph: { fontSize: 14.5, lineHeight: 18, fontWeight: "700", letterSpacing: -0.3 },
});

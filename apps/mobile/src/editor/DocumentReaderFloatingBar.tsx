import { useInkadeTranslation } from "@inkade/i18n";
import { ChatRoundQuoteIcon } from "@solar-icons/react-native/linear/chat-round-quote";
import { ListIcon } from "@solar-icons/react-native/linear/list";
import { MenuDotsIcon } from "@solar-icons/react-native/linear/menu-dots";
import React from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";
import { MOBILE_NATIVE_I18N_KEYS, NativeGlassSurface } from "../components/native/index.ts";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";

export interface DocumentReaderFloatingBarProps {
  readonly visible: boolean;
  readonly annotationsCount: number;
  readonly onOpenToc: () => void;
  readonly onOpenRelations: () => void;
  readonly onOpenTypography: () => void;
  readonly onOpenMore: () => void;
}

function ReaderBottomFade({
  surfaceBg,
  height,
  isDark,
}: {
  readonly surfaceBg: string;
  readonly height: number;
  readonly isDark: boolean;
}): React.ReactElement {
  return (
    <View pointerEvents="none" style={[styles.bottomFadeWrap, { height }]}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="inkade-reader-floating-bar-fade" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0%" stopColor={surfaceBg} stopOpacity="0" />
            <Stop offset="55%" stopColor={surfaceBg} stopOpacity="0.05" />
            <Stop offset="85%" stopColor={surfaceBg} stopOpacity="0.12" />
            <Stop offset="100%" stopColor={surfaceBg} stopOpacity={isDark ? "0.24" : "0.18"} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#inkade-reader-floating-bar-fade)" />
      </Svg>
    </View>
  );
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
  const btnRadius = theme.radii.pill === 0 ? 0 : 21;
  const surfaceBg =
    theme.paperMode === "sepia" ? theme.colors.paper.background : theme.colors.canvas;

  return (
    <View pointerEvents="box-none" style={styles.floatingDockRoot}>
      <ReaderBottomFade
        surfaceBg={surfaceBg}
        height={Math.max(insets.bottom, 10) + 78}
        isDark={theme.isDark}
      />
      <View
        pointerEvents="box-none"
        style={[styles.floatingDockWrap, { paddingBottom: Math.max(insets.bottom, 10) + 6 }]}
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
  bottomFadeWrap: { position: "absolute", left: 0, right: 0, bottom: 0 },
  floatingDockWrap: { width: "100%", paddingHorizontal: 14, alignItems: "center" },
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
  dockMoreBtn: { width: 44, minHeight: 46, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  dockLabel: { fontSize: 13, lineHeight: 17, fontWeight: "500" },
  inlineCountText: { fontSize: 13, lineHeight: 17, fontWeight: "600" },
  aaGlyph: { fontSize: 14.5, lineHeight: 18, fontWeight: "700", letterSpacing: -0.3 },
});

import { useInkadeTranslation } from "@inkade/i18n";
import { BookmarkIcon } from "@solar-icons/react-native/linear/bookmark";
import { ChecklistMinimalisticIcon } from "@solar-icons/react-native/linear/checklist-minimalistic";
import { CopyIcon } from "@solar-icons/react-native/linear/copy";
import { HighlighterIcon } from "@solar-icons/react-native/linear/highlighter";
import { StarsMinimalisticIcon } from "@solar-icons/react-native/linear/stars-minimalistic";
import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  MOBILE_NATIVE_I18N_KEYS,
  NativeGlassSurface,
} from "../components/native/index.ts";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";

export interface DocumentSelectionActionBarProps {
  readonly quote: string;
  readonly onHighlightAndNote: () => void;
  readonly onExcerpt?: (() => void) | undefined;
  readonly onAiRewrite?: (() => void) | undefined;
  readonly onCopyQuote: () => void;
  readonly onCreateTask: () => void;
}

function SelectionActionButton({
  testID,
  accessibilityLabel,
  tint,
  onPress,
  children,
}: {
  readonly testID: string;
  readonly accessibilityLabel: string;
  readonly tint: string;
  readonly onPress: () => void;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.96;

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={() => {
        void triggerSelectionHaptic(hapticsEnabled);
        onPress();
      }}
      style={({ pressed }) => [
        styles.actionButton,
        { borderRadius: theme.radii.control, backgroundColor: pressed ? tint : "transparent" },
        pressed ? { transform: [{ scale: pressScale }] } : undefined,
      ]}
    >
      {children}
    </Pressable>
  );
}

/**
 * Read-mode native glass capsule for a live text selection: Highlight & Note, attributed
 * Copy Quote, and linked Create Task. Hidden whenever the selection has no usable quote.
 */
export function DocumentSelectionActionBar({
  quote,
  onHighlightAndNote,
  onExcerpt,
  onAiRewrite,
  onCopyQuote,
  onCreateTask,
}: DocumentSelectionActionBarProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const cleanQuote = quote.trim();

  if (!cleanQuote) return null;

  const iconColor = theme.colors.statusIconForeground;
  const pressedTint = theme.isDark ? "rgba(255, 255, 255, 0.08)" : "rgba(15, 23, 42, 0.06)";

  return (
    <View
      pointerEvents="box-none"
      accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.doc.selectionActionsA11y)}
      style={[
        styles.root,
        {
          paddingLeft: Math.max(insets.left, 14),
          paddingRight: Math.max(insets.right, 14),
          paddingBottom: Math.max(insets.bottom, 10) + 6,
        },
      ]}
    >
      <NativeGlassSurface
        testID="doc-selection-action-bar"
        borderRadius={24}
        strong
        style={styles.capsule}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.scrollRow}
        >
          <SelectionActionButton
            testID="doc-selection-quote-btn"
            accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.doc.selectionQuote)}
            tint={pressedTint}
            onPress={onCopyQuote}
          >
            <CopyIcon size={17} color={iconColor} />
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.15}
              style={[styles.actionLabel, { color: theme.colors.foreground }]}
            >
              {t(MOBILE_NATIVE_I18N_KEYS.doc.selectionQuote)}
            </Text>
          </SelectionActionButton>

          <View pointerEvents="none" style={[styles.divider, { backgroundColor: theme.colors.hairline }]} />

          <SelectionActionButton
            testID="doc-selection-annotate-btn"
            accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.doc.selectionAnnotate)}
            tint={pressedTint}
            onPress={onHighlightAndNote}
          >
            <HighlighterIcon size={17} color={theme.colors.actionTint} />
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.15}
              style={[styles.actionLabel, { color: theme.colors.actionTint }]}
            >
              {t(MOBILE_NATIVE_I18N_KEYS.doc.selectionAnnotate)}
            </Text>
          </SelectionActionButton>

          {onExcerpt ? (
            <>
              <View pointerEvents="none" style={[styles.divider, { backgroundColor: theme.colors.hairline }]} />
              <SelectionActionButton
                testID="doc-selection-excerpt-btn"
                accessibilityLabel={t("mobile.doc.selectionExcerpt")}
                tint={pressedTint}
                onPress={onExcerpt}
              >
                <BookmarkIcon size={17} color={iconColor} />
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.15}
                  style={[styles.actionLabel, { color: theme.colors.foreground }]}
                >
                  {t("mobile.doc.selectionExcerpt")}
                </Text>
              </SelectionActionButton>
            </>
          ) : null}

          <View pointerEvents="none" style={[styles.divider, { backgroundColor: theme.colors.hairline }]} />

          <SelectionActionButton
            testID="doc-selection-task-btn"
            accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.doc.selectionTask)}
            tint={pressedTint}
            onPress={onCreateTask}
          >
            <ChecklistMinimalisticIcon size={17} color={iconColor} />
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.15}
              style={[styles.actionLabel, { color: theme.colors.foreground }]}
            >
              {t(MOBILE_NATIVE_I18N_KEYS.doc.selectionTask)}
            </Text>
          </SelectionActionButton>

          {onAiRewrite ? (
            <>
              <View pointerEvents="none" style={[styles.divider, { backgroundColor: theme.colors.hairline }]} />
              <SelectionActionButton
                testID="doc-selection-ai-btn"
                accessibilityLabel={t("mobile.doc.selectionAiRewrite")}
                tint={pressedTint}
                onPress={onAiRewrite}
              >
                <StarsMinimalisticIcon size={17} color={theme.colors.actionTint} />
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.15}
                  style={[styles.actionLabel, { color: theme.colors.foreground }]}
                >
                  {t("mobile.doc.selectionAiRewrite")}
                </Text>
              </SelectionActionButton>
            </>
          ) : null}
        </ScrollView>
      </NativeGlassSurface>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { width: "100%", alignItems: "center" },
  capsule: {
    width: "100%",
    maxWidth: 520,
    minHeight: 50,
    paddingHorizontal: 5,
    paddingVertical: 3,
  },
  scrollRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    flexGrow: 1,
    justifyContent: "space-around",
  },
  actionButton: {
    minWidth: 44,
    minHeight: 44,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  actionLabel: { fontSize: 13, lineHeight: 17, fontWeight: "500" },
  divider: { width: StyleSheet.hairlineWidth, height: 22, flexShrink: 0 },
});

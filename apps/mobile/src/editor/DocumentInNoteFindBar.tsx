import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { AltArrowUpIcon } from "@solar-icons/react-native/linear/alt-arrow-up";
import { CloseIcon } from "@solar-icons/react-native/linear/close";
import { CloseCircleIcon } from "@solar-icons/react-native/linear/close-circle";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import React from "react";
import { Keyboard, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { KeyboardStickyAdapter } from "../features/capture/KeyboardStickyAdapter.tsx";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import {
  formatInNoteFindCounter,
  type InNoteFindCounterState,
} from "./document-inspector-helpers.ts";

export { formatInNoteFindCounter, type InNoteFindCounterState };

export interface DocumentInNoteFindBarProps {
  readonly query: string;
  readonly currentMatch: number;
  readonly totalMatches: number;
  readonly onChangeQuery: (nextQuery: string) => void;
  readonly onStepPrev: () => void;
  readonly onStepNext: () => void;
  readonly onClose: () => void;
  readonly testID?: string | undefined;
}

/**
 * Bear 2 inspired bottom thumb-zone In-Note Find bar docked above the keyboard (or Android
 * gesture bar when IME is closed), with crisp 48dp prev/next/close targets and tabular counters.
 */
export function DocumentInNoteFindBar({
  query,
  currentMatch,
  totalMatches,
  onChangeQuery,
  onStepPrev,
  onStepNext,
  onClose,
  testID,
}: DocumentInNoteFindBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const counter = formatInNoteFindCounter(
    query,
    currentMatch,
    totalMatches,
    t("mobile.doc.findNoMatches"),
  );
  const canStep = totalMatches > 0;

  return (
    <KeyboardStickyAdapter offset={{ closed: 0, opened: insets.bottom }}>
      <View
        testID={testID ?? "doc-in-note-find-bar"}
        style={[
          styles.dock,
          {
            backgroundColor: theme.colors.popover || theme.colors.card,
            borderTopColor: theme.colors.border,
            borderTopWidth: Math.max(StyleSheet.hairlineWidth, theme.borderWidth),
            paddingBottom: Math.max(insets.bottom, 8),
          },
        ]}
      >
        <View
          style={[
            styles.inputWrap,
            {
              backgroundColor: theme.colors.muted,
              borderColor: theme.colors.border,
              borderWidth: theme.borderWidth,
              borderRadius: theme.radii.control,
            },
          ]}
        >
          <MagnifierIcon size={17} color={theme.colors.mutedForeground} />
          <TextInput
            testID="doc-find-input"
            value={query}
            onChangeText={onChangeQuery}
            placeholder={t("mobile.doc.findPlaceholder")}
            placeholderTextColor={theme.colors.mutedForeground}
            accessibilityLabel={t("mobile.doc.findPlaceholder")}
            cursorColor={theme.colors.primary}
            keyboardAppearance={theme.isDark ? "dark" : "light"}
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            onSubmitEditing={() => {
              if (canStep) onStepNext();
            }}
            style={[styles.input, { color: theme.colors.foreground }]}
          />

          {counter.kind !== "empty" ? (
            <Text
              testID="doc-find-counter"
              numberOfLines={1}
              maxFontSizeMultiplier={1.15}
              style={[
                styles.counter,
                {
                  color:
                    counter.kind === "no_matches"
                      ? theme.colors.destructive
                      : theme.colors.mutedForeground,
                },
              ]}
            >
              {counter.text}
            </Text>
          ) : null}

          {query.length > 0 ? (
            <Pressable
              testID="doc-find-clear-btn"
              accessibilityRole="button"
              accessibilityLabel={t("mobile.shell.clearSearchAria")}
              hitSlop={6}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                onChangeQuery("");
              }}
              style={styles.clearBtn}
            >
              <CloseCircleIcon size={17} color={theme.colors.mutedForeground} />
            </Pressable>
          ) : null}
        </View>

        <Pressable
          testID="doc-find-prev-btn"
          accessibilityRole="button"
          accessibilityLabel={t("mobile.doc.findPrev")}
          accessibilityState={{ disabled: !canStep }}
          disabled={!canStep}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onStepPrev();
          }}
          style={({ pressed }) => [
            styles.navBtn,
            {
              borderRadius: theme.radii.control,
              backgroundColor: pressed ? theme.colors.surfaceActive : "transparent",
              opacity: canStep ? 1 : 0.34,
            },
          ]}
        >
          <AltArrowUpIcon size={20} color={theme.colors.foreground} />
        </Pressable>

        <Pressable
          testID="doc-find-next-btn"
          accessibilityRole="button"
          accessibilityLabel={t("mobile.doc.findNext")}
          accessibilityState={{ disabled: !canStep }}
          disabled={!canStep}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onStepNext();
          }}
          style={({ pressed }) => [
            styles.navBtn,
            {
              borderRadius: theme.radii.control,
              backgroundColor: pressed ? theme.colors.surfaceActive : "transparent",
              opacity: canStep ? 1 : 0.34,
            },
          ]}
        >
          <AltArrowDownIcon size={20} color={theme.colors.foreground} />
        </Pressable>

        <Pressable
          testID="doc-find-close-btn"
          accessibilityRole="button"
          accessibilityLabel={t("mobile.common.close")}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            Keyboard.dismiss();
            onClose();
          }}
          style={({ pressed }) => [
            styles.navBtn,
            {
              borderRadius: theme.radii.control,
              backgroundColor: pressed ? theme.colors.surfaceActive : "transparent",
            },
          ]}
        >
          <CloseIcon size={19} color={theme.colors.mutedForeground} />
        </Pressable>
      </View>
    </KeyboardStickyAdapter>
  );
}

const styles = StyleSheet.create({
  dock: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    paddingTop: 8,
    paddingHorizontal: 10,
    gap: 2,
  },
  inputWrap: {
    flex: 1,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 10,
    paddingRight: 6,
    gap: 6,
  },
  input: {
    flex: 1,
    fontSize: 16,
    lineHeight: 22,
    paddingVertical: 8,
  },
  counter: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  clearBtn: {
    minWidth: 36,
    minHeight: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  navBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
  },
});

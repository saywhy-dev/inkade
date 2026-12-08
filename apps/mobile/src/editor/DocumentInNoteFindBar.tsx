import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { AltArrowUpIcon } from "@solar-icons/react-native/linear/alt-arrow-up";
import { CloseIcon } from "@solar-icons/react-native/linear/close";
import { CloseCircleIcon } from "@solar-icons/react-native/linear/close-circle";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import React from "react";
import { Keyboard, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";
import { NativeGlassSurface } from "../components/native/index.ts";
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

function FindBarBottomFade({
  surfaceBg,
  height,
}: {
  readonly surfaceBg: string;
  readonly height: number;
}): React.ReactElement {
  return (
    <View pointerEvents="none" style={[styles.bottomFadeWrap, { height }]}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="inkade-find-bar-fade" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0%" stopColor={surfaceBg} stopOpacity="0" />
            <Stop offset="45%" stopColor={surfaceBg} stopOpacity="0.85" />
            <Stop offset="78%" stopColor={surfaceBg} stopOpacity="1" />
            <Stop offset="100%" stopColor={surfaceBg} stopOpacity="1" />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#inkade-find-bar-fade)" />
      </Svg>
    </View>
  );
}

function FindBarNavButton({
  testID,
  label,
  disabled = false,
  btnRadius,
  pressedTint,
  hitSlop,
  onPress,
  children,
}: {
  readonly testID: string;
  readonly label: string;
  readonly disabled?: boolean | undefined;
  readonly btnRadius: number;
  readonly pressedTint: string;
  readonly hitSlop: { readonly top: number; readonly bottom: number; readonly left: number; readonly right: number };
  readonly onPress: () => void;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={disabled ? { disabled: true } : undefined}
      disabled={disabled}
      hitSlop={hitSlop}
      onPress={() => {
        void triggerSelectionHaptic(hapticsEnabled);
        onPress();
      }}
      style={({ pressed }) => [
        styles.navBtn,
        {
          borderRadius: btnRadius,
          backgroundColor: pressed ? pressedTint : "transparent",
          opacity: disabled ? 0.34 : 1,
        },
      ]}
    >
      {children}
    </Pressable>
  );
}

function FindBarInputField({
  query,
  counter,
  counterColor,
  canStep,
  onChangeQuery,
  onStepNext,
}: {
  readonly query: string;
  readonly counter: InNoteFindCounterState;
  readonly counterColor: string;
  readonly canStep: boolean;
  readonly onChangeQuery: (nextQuery: string) => void;
  readonly onStepNext: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  return (
    <View style={styles.inputWrap}>
      <MagnifierIcon size={17} color={theme.colors.statusIconForeground} />
      <TextInput
        testID="doc-find-input"
        value={query}
        onChangeText={onChangeQuery}
        placeholder={t("mobile.doc.findPlaceholder")}
        placeholderTextColor={theme.colors.mutedForeground}
        accessibilityLabel={t("mobile.doc.findPlaceholder")}
        cursorColor={theme.colors.actionTint}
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
          style={[styles.counter, theme.typography.tabularNums, { color: counterColor }]}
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
          <CloseCircleIcon size={17} color={theme.colors.statusIconForeground} />
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * Bear 2 inspired floating bottom thumb-zone In-Note Find glass capsule docked above the
 * keyboard (or Android gesture bar when IME is closed), with ergonomic 44–48dp prev/next/close
 * targets and tabular match counters.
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

  const counter = formatInNoteFindCounter(query, currentMatch, totalMatches, t("mobile.doc.findNoMatches"));
  const canStep = totalMatches > 0;
  const pressedTint = theme.isDark ? "rgba(255, 255, 255, 0.09)" : "rgba(15, 23, 42, 0.06)";
  const btnRadius = theme.radii.pill === 0 ? 0 : 18;
  let counterColor = theme.colors.mutedForeground;
  if (counter.kind === "no_matches") counterColor = theme.colors.destructive;
  else if (counter.kind === "matches") counterColor = theme.colors.actionTint;

  const surfaceBg =
    theme.paperMode === "sepia" ? theme.colors.paper.background : theme.colors.canvas;

  return (
    <View pointerEvents="box-none" style={styles.root}>
      <FindBarBottomFade surfaceBg={surfaceBg} height={Math.max(insets.bottom, 10) + 86} />
      <KeyboardStickyAdapter offset={{ closed: 0, opened: insets.bottom }} style={styles.stickyRoot}>
        <NativeGlassSurface
          testID={testID ?? "doc-in-note-find-bar"}
          borderRadius={22}
          strong
          style={[styles.floatingCapsule, { marginBottom: Math.max(insets.bottom, 8) + 6 }]}
        >
          <FindBarInputField
            query={query}
            counter={counter}
            counterColor={counterColor}
            canStep={canStep}
            onChangeQuery={onChangeQuery}
            onStepNext={onStepNext}
          />
          <View pointerEvents="none" style={[styles.divider, { backgroundColor: theme.colors.surfaceRim }]} />
          <FindBarNavButton
            testID="doc-find-prev-btn"
            label={t("mobile.doc.findPrev")}
            disabled={!canStep}
            btnRadius={btnRadius}
            pressedTint={pressedTint}
            hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
            onPress={onStepPrev}
          >
            <AltArrowUpIcon size={20} color={theme.colors.foreground} />
          </FindBarNavButton>
          <FindBarNavButton
            testID="doc-find-next-btn"
            label={t("mobile.doc.findNext")}
            disabled={!canStep}
            btnRadius={btnRadius}
            pressedTint={pressedTint}
            hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
            onPress={onStepNext}
          >
            <AltArrowDownIcon size={20} color={theme.colors.foreground} />
          </FindBarNavButton>
          <FindBarNavButton
            testID="doc-find-close-btn"
            label={t("mobile.common.close")}
            btnRadius={btnRadius}
            pressedTint={pressedTint}
            hitSlop={{ top: 4, bottom: 4, left: 2, right: 4 }}
            onPress={() => {
              Keyboard.dismiss();
              onClose();
            }}
          >
            <CloseIcon size={19} color={theme.colors.statusIconForeground} />
          </FindBarNavButton>
        </NativeGlassSurface>
      </KeyboardStickyAdapter>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { width: "100%", position: "relative" },
  bottomFadeWrap: { position: "absolute", left: 0, right: 0, bottom: 0 },
  stickyRoot: { width: "100%" },
  floatingCapsule: {
    marginHorizontal: 14,
    minHeight: 50,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 12,
    paddingRight: 4,
    paddingVertical: 3,
    gap: 2,
  },
  inputWrap: { flex: 1, minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6 },
  input: { flex: 1, fontSize: 15.5, lineHeight: 21, paddingVertical: 8 },
  counter: { fontSize: 13, lineHeight: 17, fontWeight: "600", fontVariant: ["tabular-nums"] },
  clearBtn: { minWidth: 36, minHeight: 40, alignItems: "center", justifyContent: "center" },
  divider: { width: StyleSheet.hairlineWidth, height: 20, marginHorizontal: 2 },
  navBtn: { minWidth: 42, minHeight: 44, alignItems: "center", justifyContent: "center" },
});

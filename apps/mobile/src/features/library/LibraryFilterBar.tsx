import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { router } from "expo-router";
import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";
import {
  MobileChip,
  MobileSegmentedControl,
  type MobileSegmentedOption,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../../theme/tokens.ts";
import type { LibraryViewMode } from "./library-helpers.ts";

export interface LibraryFilterBarProps {
  readonly viewSegmentOptions: readonly MobileSegmentedOption<LibraryViewMode>[];
  readonly viewMode: LibraryViewMode;
  readonly onSelectViewMode: (next: LibraryViewMode) => void;
  readonly activeSpaces: readonly Space[];
  readonly selectedSpaceId: SpaceId | null;
  readonly onSelectSpaceId: (spaceId: SpaceId | null) => void;
  readonly hapticsEnabled: boolean;
}

export function LibraryFilterBar({
  viewSegmentOptions,
  viewMode,
  onSelectViewMode,
  activeSpaces,
  selectedSpaceId,
  onSelectSpaceId,
  hapticsEnabled,
}: LibraryFilterBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <>
      <View style={[styles.segmentedWrap, { paddingHorizontal: theme.spacing.screenX }]}>
        <MobileSegmentedControl
          variant="chips"
          options={viewSegmentOptions}
          value={viewMode}
          onChange={onSelectViewMode}
          accessibilityLabel={t("mobile.common.viewMode")}
          testID="library-view-segmented-control"
        />
      </View>

      <View style={[styles.searchBarWrap, { paddingHorizontal: theme.spacing.screenX }]}>
        <Pressable
          testID="library-search-trigger"
          accessibilityRole="search"
          accessibilityLabel={t("mobile.search.title")}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            router.push("/search");
          }}
          style={({ pressed }) => [
            styles.searchPill,
            {
              backgroundColor: pressed
                ? theme.colors.surfaceActive
                : theme.colors.subtleSurface,
              borderRadius: theme.radii.pill === 0 ? 0 : 12,
            },
          ]}
        >
          <MagnifierIcon size={18} color={theme.colors.statusIconForeground} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
            style={{
              flex: 1,
              fontSize: 15,
              lineHeight: 20,
              color: theme.colors.mutedForeground,
            }}
          >
            {t("mobile.common.searchPlaceholder")}
          </Text>
        </Pressable>
      </View>

      <View style={styles.chipsWrap}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.chipsScroll}
          contentContainerStyle={[
            styles.chipsContent,
            {
              paddingLeft: theme.spacing.screenX,
              paddingRight: theme.spacing.screenX + 16,
            },
          ]}
        >
          <MobileChip
            testID="library-space-all"
            label={t("mobile.library.allSpaces")}
            selected={selectedSpaceId === null}
            onPress={() => onSelectSpaceId(null)}
          />
          {activeSpaces.map((space) => (
            <MobileChip
              key={space.id}
              testID={`library-space-${space.id}`}
              label={space.name}
              dotColor={resolveSpaceColor(space.color)}
              selected={selectedSpaceId === space.id}
              onPress={() => onSelectSpaceId(space.id)}
            />
          ))}
        </ScrollView>

        <View pointerEvents="none" style={styles.chipsRightFade}>
          <Svg width="100%" height="100%">
            <Defs>
              <LinearGradient id="library-space-chips-fade" x1="0" y1="0" x2="1" y2="0">
                <Stop offset="0" stopColor={theme.colors.canvas} stopOpacity={0} />
                <Stop offset="1" stopColor={theme.colors.canvas} stopOpacity={1} />
              </LinearGradient>
            </Defs>
            <Rect width="100%" height="100%" fill="url(#library-space-chips-fade)" />
          </Svg>
        </View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  segmentedWrap: { paddingBottom: 10 },
  searchBarWrap: { paddingBottom: 10 },
  searchPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 48,
    paddingHorizontal: 14,
  },
  chipsWrap: { position: "relative", flexShrink: 0 },
  chipsScroll: { flexGrow: 0, flexShrink: 0 },
  chipsContent: { gap: 8, paddingBottom: 12, alignItems: "center" },
  chipsRightFade: { position: "absolute", top: 0, right: 0, bottom: 0, width: 28 },
});

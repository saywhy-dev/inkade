import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Tuning2Icon } from "@solar-icons/react-native/linear/tuning-2";
import React, { useMemo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import {
  MobileFilterBar,
  MobileSegmentedControl,
  type MobileFilterOption,
  type MobileSegmentedOption,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../../theme/tokens.ts";
import type { LibraryViewMode } from "./library-helpers.ts";

const ALL_SPACES_KEY = "__all_spaces__";

export interface LibraryFilterBarProps {
  readonly viewSegmentOptions: readonly MobileSegmentedOption<LibraryViewMode>[];
  readonly viewMode: LibraryViewMode;
  readonly onSelectViewMode: (next: LibraryViewMode) => void;
  readonly onPressFilter: () => void;
  readonly hasActiveFilter: boolean;
  readonly activeSpaces: readonly Space[];
  readonly selectedSpaceId: SpaceId | null;
  readonly onSelectSpaceId: (spaceId: SpaceId | null) => void;
}

export function LibraryFilterBar({
  viewSegmentOptions,
  viewMode,
  onSelectViewMode,
  onPressFilter,
  hasActiveFilter,
  activeSpaces,
  selectedSpaceId,
  onSelectSpaceId,
}: LibraryFilterBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const spaceFilterOptions = useMemo<readonly MobileFilterOption<string>[]>(
    () => [
      {
        key: ALL_SPACES_KEY,
        label: t("mobile.library.allSpaces"),
        testID: "library-space-all",
      },
      ...activeSpaces.map((space) => ({
        key: space.id,
        label: space.name,
        dotColor: resolveSpaceColor(space.color),
        testID: `library-space-${space.id}`,
      })),
    ],
    [activeSpaces, t],
  );

  return (
    <View style={{ backgroundColor: theme.colors.canvas, borderBottomColor: theme.colors.hairline, borderBottomWidth: StyleSheet.hairlineWidth }}>
      <View
        style={[
          styles.topRow,
          { paddingHorizontal: theme.spacing.screenX },
        ]}
      >
        <View style={styles.segmentedSlot}>
          <MobileSegmentedControl
            variant="chips"
            options={viewSegmentOptions}
            value={viewMode}
            onChange={onSelectViewMode}
            accessibilityLabel={t("mobile.common.viewMode")}
            testID="library-view-segmented-control"
          />
        </View>
        <Pressable
          testID="library-view-filter-btn"
          accessibilityRole="button"
          accessibilityLabel={t("mobile.common.viewMode")}
          hitSlop={6}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onPressFilter();
          }}
          style={({ pressed }) => [
            styles.filterBtn,
            {
              backgroundColor: theme.colors.subtleSurface,
              borderColor: theme.colors.surfaceRim,
              borderRadius: 17,
              opacity: pressed ? 0.78 : 1,
            },
          ]}
        >
          <Tuning2Icon size={17} color={theme.colors.statusIconForeground} />
          {hasActiveFilter ? (
            <View
              style={[
                styles.filterBadge,
                {
                  backgroundColor: theme.colors.actionTint,
                  borderColor: theme.colors.canvas,
                },
              ]}
            />
          ) : null}
        </Pressable>
      </View>

      {viewMode !== "trash" ? (
        <View style={styles.chipsWrap}>
          <MobileFilterBar
            testID="library-space-filter-bar"
            options={spaceFilterOptions}
            selectedKey={selectedSpaceId ?? ALL_SPACES_KEY}
            allKey={ALL_SPACES_KEY}
            onSelect={(next) => {
              if (!next || next === ALL_SPACES_KEY) {
                onSelectSpaceId(null);
                return;
              }
              onSelectSpaceId(next as SpaceId);
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingBottom: 8,
  },
  segmentedSlot: { flex: 1, minWidth: 0 },
  filterBtn: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    position: "relative",
  },
  filterBadge: {
    position: "absolute",
    top: 3,
    right: 3,
    width: 7,
    height: 7,
    borderRadius: 3.5,
    borderWidth: 1.5,
  },
  chipsWrap: { paddingBottom: 8 },
});

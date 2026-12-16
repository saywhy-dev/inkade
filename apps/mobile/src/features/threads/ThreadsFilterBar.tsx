import { CloseIcon } from "@solar-icons/react-native/linear/close";
import React, { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import {
  MobileChip,
  MobileFilterBar,
  type MobileFilterOption,
  type MobileSegmentedOption,
} from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { ThreadFilterTab } from "./threads-helpers.ts";

export interface ThreadsFilterBarProps {
  readonly segmentOptions: readonly MobileSegmentedOption<ThreadFilterTab>[];
  readonly activeFilter: ThreadFilterTab;
  readonly adeFilter: string | null;
  readonly onSelectFilter: (next: ThreadFilterTab) => void;
  readonly onClearAdeFilter: () => void;
}

/**
 * Status filter bar for the Threads screen, preserving ADE deep-link chip clearing
 * alongside toggle-deselect semantics.
 */
export function ThreadsFilterBar({
  segmentOptions,
  activeFilter,
  adeFilter,
  onSelectFilter,
  onClearAdeFilter,
}: ThreadsFilterBarProps): React.ReactElement {
  const { theme } = useMobileTheme();

  const filterOptions = useMemo<readonly MobileFilterOption<ThreadFilterTab>[]>(
    () =>
      segmentOptions.map((option) => ({
        key: option.value,
        label: option.label,
        count: option.count,
        testID: option.testID,
      })),
    [segmentOptions],
  );

  return (
    <View style={styles.root}>
      <MobileFilterBar
        testID="threads-segmented-control"
        options={filterOptions}
        selectedKey={activeFilter}
        allKey="all"
        onSelect={(next) => onSelectFilter(next ?? "all")}
        leadingAction={
          adeFilter ? (
            <MobileChip
              testID="threads-ade-filter-chip"
              label={adeFilter}
              selected
              tone="accent"
              icon={<CloseIcon size={14} color={theme.colors.actionTint} />}
              onPress={onClearAdeFilter}
            />
          ) : undefined
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { paddingBottom: 8 },
});

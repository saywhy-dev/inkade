import React, { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import {
  MobileFilterBar,
  type MobileFilterOption,
  type MobileSegmentedOption,
} from "../../components/native/index.ts";
import type { MobileInboxSegment } from "./inbox-helpers.ts";

export interface InboxFilterBarProps {
  readonly segmentOptions: readonly MobileSegmentedOption<MobileInboxSegment>[];
  readonly segment: MobileInboxSegment;
  readonly onSelectSegment: (next: MobileInboxSegment) => void;
}

/**
 * Filter bar for the Inbox tab with shared toggle-deselect and "All" reset semantics.
 */
export function InboxFilterBar({
  segmentOptions,
  segment,
  onSelectSegment,
}: InboxFilterBarProps): React.ReactElement {

  const filterOptions = useMemo<readonly MobileFilterOption<MobileInboxSegment>[]>(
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
        testID="inbox-segmented-control"
        options={filterOptions}
        selectedKey={segment}
        allKey="pending"
        onSelect={(next) => onSelectSegment(next ?? "pending")}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { paddingBottom: 8 },
});

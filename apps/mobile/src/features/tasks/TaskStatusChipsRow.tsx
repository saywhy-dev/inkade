import type { WorkflowStateId, WorkflowStateRecord } from "@inkade/core";
import React from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { MobileChip } from "../../components/native/index.ts";

interface TaskStatusChipsRowProps {
  readonly statusId: WorkflowStateId | null | undefined;
  readonly workflowStates: readonly WorkflowStateRecord[];
  readonly onChangeStatus: (statusId: WorkflowStateId) => void;
  readonly testIDPrefix?: string | undefined;
}

/**
 * Reusable horizontal workflow-state chip group shared by the task detail sheet and the
 * single-layer quick-action sheet (no independent state or sheet nesting).
 */
export function TaskStatusChipsRow({
  statusId,
  workflowStates,
  onChangeStatus,
  testIDPrefix,
}: TaskStatusChipsRowProps): React.ReactElement | null {
  if (workflowStates.length === 0) return null;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
      <View style={styles.row}>
        {workflowStates.map((wf) => (
          <MobileChip
            key={wf.id}
            testID={testIDPrefix ? `${testIDPrefix}${wf.id}` : undefined}
            label={wf.name}
            selected={statusId === wf.id}
            onPress={() => onChangeStatus(wf.id)}
          />
        ))}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
});

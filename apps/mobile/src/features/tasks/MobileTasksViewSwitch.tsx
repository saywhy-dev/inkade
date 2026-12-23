/**
 * Top-level List / Agenda switch for the Mobile Tasks screen. Reuses the canonical
 * segmented pill primitive so both views never drift in height or typography.
 */
import {
  MOBILE_TASKS_VIEW_MODES,
  type MobileTasksViewMode,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React, { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import {
  MobileSegmentedControl,
  type MobileSegmentedOption,
} from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export type { MobileTasksViewMode };

export interface MobileTasksViewSwitchProps {
  readonly value: MobileTasksViewMode;
  readonly unscheduledCount?: number | undefined;
  readonly onChange: (mode: MobileTasksViewMode) => void;
  readonly trailing?: React.ReactNode | undefined;
}

export function MobileTasksViewSwitch({
  value,
  unscheduledCount = 0,
  onChange,
  trailing,
}: MobileTasksViewSwitchProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const options = useMemo<readonly MobileSegmentedOption<MobileTasksViewMode>[]>(
    () => [
      {
        value: MOBILE_TASKS_VIEW_MODES.byKey.List,
        label: t("mobile.agenda.modeList"),
        testID: "tasks-mode-list",
      },
      {
        value: MOBILE_TASKS_VIEW_MODES.byKey.Agenda,
        label: t("mobile.agenda.modeAgenda"),
        testID: "tasks-mode-agenda",
      },
      {
        value: MOBILE_TASKS_VIEW_MODES.byKey.Unscheduled,
        label: t("mobile.agenda.unscheduledButton", { count: unscheduledCount }),
        testID: "tasks-mode-unscheduled",
      },
    ],
    [t, unscheduledCount],
  );

  return (
    <View
      style={[
        styles.root,
        {
          paddingHorizontal: theme.spacing.screenX,
          paddingTop: 6,
          paddingBottom: 6,
          borderBottomColor: theme.colors.hairline,
          backgroundColor: theme.colors.canvas,
        },
      ]}
    >
      <View style={styles.row}>
        <View style={styles.switchSlot}>
          <MobileSegmentedControl
            variant="pill"
            options={options}
            value={value}
            onChange={onChange}
            accessibilityLabel={t("mobile.agenda.modeSwitchLabel")}
            testID="tasks-mode-switch"
          />
        </View>
        {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { borderBottomWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  switchSlot: { flex: 1, minWidth: 0 },
  trailing: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 },
});

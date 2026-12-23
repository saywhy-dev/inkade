import type { ProjectStatus, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { MobileChip, MobileInput, SpacePickerChips } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { SPACE_COLOR_HEX } from "../../theme/tokens.ts";
import {
  deriveProjectKeyPrefix,
  PROJECT_STATUS_LIST,
  resolveProjectStatusLabelKey,
} from "./project-helpers.ts";
import {
  PROJECT_FORM_COLOR_KEYS,
  resolveSpaceColorLabelKey,
} from "./ProjectFormSheet.helpers.ts";

export interface ProjectFormSheetFieldsProps {
  readonly mode: "create" | "edit";
  readonly spaces: readonly Space[];
  readonly name: string;
  readonly keyPrefix: string;
  readonly keyTouched: boolean;
  readonly spaceId: SpaceId | undefined;
  readonly status: ProjectStatus;
  readonly color: string;
  readonly targetDate: string;
  readonly summary: string;
  readonly errorText: string | null;
  readonly targetDateError: string | null;
  readonly onChangeName: (next: string) => void;
  readonly onChangeKeyPrefix: (next: string) => void;
  readonly onMarkKeyTouched: () => void;
  readonly onClearError: () => void;
  readonly onSelectSpace: (spaceId: SpaceId) => void;
  readonly onSelectStatus: (status: ProjectStatus) => void;
  readonly onSelectColor: (colorKey: string) => void;
  readonly onChangeTargetDate: (next: string) => void;
  readonly onClearTargetDateError: () => void;
  readonly onChangeSummary: (next: string) => void;
}

export function ProjectFormSheetFields({
  mode,
  spaces,
  name,
  keyPrefix,
  keyTouched,
  spaceId,
  status,
  color,
  targetDate,
  summary,
  errorText,
  targetDateError,
  onChangeName,
  onChangeKeyPrefix,
  onMarkKeyTouched,
  onClearError,
  onSelectSpace,
  onSelectStatus,
  onSelectColor,
  onChangeTargetDate,
  onClearTargetDateError,
  onChangeSummary,
}: ProjectFormSheetFieldsProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <View style={styles.formBody}>
      <MobileInput
        testID="project-form-name-input"
        label={t("mobile.projects.nameLabel")}
        placeholder={t("mobile.projects.namePlaceholder")}
        value={name}
        error={errorText}
        onChangeText={(next) => {
          onChangeName(next);
          if (mode === "create" && !keyTouched) {
            onChangeKeyPrefix(deriveProjectKeyPrefix(next));
          }
          if (errorText) onClearError();
        }}
      />

      {mode === "create" ? (
        <MobileInput
          testID="project-form-prefix-input"
          label={t("mobile.projects.keyPrefixLabel")}
          value={keyPrefix}
          maxLength={8}
          autoCapitalize="characters"
          onChangeText={(next) => {
            onMarkKeyTouched();
            onChangeKeyPrefix(next.toUpperCase());
          }}
        />
      ) : null}

      {mode === "create" && spaces.length > 0 ? (
        <SpacePickerChips spaces={spaces} selectedSpaceId={spaceId} onSelect={onSelectSpace} />
      ) : null}

      <View style={styles.fieldGroup}>
        <Text style={[styles.fieldLabel, { color: theme.colors.foreground }]}>
          {t("mobile.projects.statusLabel")}
        </Text>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipsRow}
        >
          {PROJECT_STATUS_LIST.map((item) => (
            <MobileChip
              key={item}
              testID={`project-form-status-${item}`}
              label={t(resolveProjectStatusLabelKey(item))}
              selected={status === item}
              onPress={() => onSelectStatus(item)}
            />
          ))}
        </ScrollView>
      </View>

      <View style={styles.fieldGroup}>
        <Text style={[styles.fieldLabel, { color: theme.colors.foreground }]}>
          {t("projects.colorLabel")}
        </Text>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipsRow}
        >
          {PROJECT_FORM_COLOR_KEYS.map((colorKey) => (
            <MobileChip
              key={colorKey}
              testID={`project-form-color-${colorKey}`}
              label={t(resolveSpaceColorLabelKey(colorKey))}
              dotColor={SPACE_COLOR_HEX[colorKey]}
              selected={color === colorKey}
              onPress={() => onSelectColor(colorKey)}
            />
          ))}
        </ScrollView>
      </View>

      <MobileInput
        testID="project-form-target-date-input"
        label={t("mobile.projects.targetDateLabel")}
        placeholder={t("mobile.projects.targetDateLabel")}
        value={targetDate}
        error={targetDateError}
        onChangeText={(next) => {
          onChangeTargetDate(next);
          if (targetDateError) onClearTargetDateError();
        }}
      />

      <MobileInput
        testID="project-form-summary-input"
        label={t("mobile.projects.summaryLabel")}
        placeholder={t("mobile.projects.summaryPlaceholder")}
        value={summary}
        multiline
        numberOfLines={3}
        onChangeText={onChangeSummary}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  formBody: {
    gap: 14,
    paddingBottom: 16,
  },
  fieldGroup: {
    gap: 8,
  },
  fieldLabel: {
    fontSize: 13.5,
    lineHeight: 19,
    fontWeight: "600",
  },
  chipsRow: {
    flexDirection: "row",
    gap: 8,
  },
});

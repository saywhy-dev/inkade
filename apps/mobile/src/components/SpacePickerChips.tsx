import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../theme/tokens.ts";

export interface SpacePickerChipsProps {
  readonly spaces: readonly Space[];
  readonly selectedSpaceId: SpaceId | undefined;
  readonly onSelect: (spaceId: SpaceId) => void;
}

export function SpacePickerChips({
  spaces,
  selectedSpaceId,
  onSelect,
}: SpacePickerChipsProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  if (spaces.length === 0) {
    return null;
  }

  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: theme.colors.foreground }]}>
        {t("mobile.capture.spaceLabel")}
      </Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.spaceChips}
      >
        {spaces.map((sp) => {
          const active = sp.id === selectedSpaceId;
          return (
            <Pressable
              key={sp.id}
              onPress={() => onSelect(sp.id)}
              style={[
                styles.spaceChip,
                {
                  backgroundColor: active ? theme.colors.subtle : theme.colors.card,
                  borderColor: active ? theme.colors.input : theme.colors.border,
                },
              ]}
            >
              <View
                style={[
                  styles.spaceDot,
                  { backgroundColor: resolveSpaceColor(sp.color) },
                ]}
              />
              <Text style={[styles.spaceChipText, { color: theme.colors.foreground }]}>
                {sp.name}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: 8 },
  label: { fontSize: 13.5, fontWeight: "600" },
  spaceChips: { gap: 8 },
  spaceChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
  },
  spaceDot: { width: 6, height: 6, borderRadius: 3 },
  spaceChipText: { fontSize: 13, fontWeight: "500" },
});

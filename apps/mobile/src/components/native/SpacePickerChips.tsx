import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../../theme/tokens.ts";
import { MobileChip } from "./MobileChip.tsx";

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
        contentContainerStyle={styles.spaceRow}
      >
        {spaces.map((sp) => {
          const active = sp.id === selectedSpaceId;
          return (
            <MobileChip
              key={sp.id}
              label={sp.name}
              dotColor={resolveSpaceColor(sp.color)}
              selected={active}
              onPress={() => onSelect(sp.id)}
            />
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: 8 },
  label: { fontSize: 13.5, lineHeight: 19, fontWeight: "600" },
  spaceRow: { flexDirection: "row", gap: 8 },
});

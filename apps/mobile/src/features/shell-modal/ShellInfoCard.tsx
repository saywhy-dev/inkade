import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { InfoRow, type InfoRowItem } from "../../components/MobileShellPrimitives.tsx";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface ShellInfoCardProps {
  readonly title: string;
  readonly rows: readonly InfoRowItem[];
  readonly children: React.ReactNode;
  readonly onLayoutY?: ((y: number) => void) | undefined;
}

export function ShellInfoCard({
  title,
  rows,
  children,
  onLayoutY,
}: ShellInfoCardProps): React.ReactElement {
  const { theme } = useMobileTheme();

  return (
    <View
      style={styles.section}
      onLayout={
        onLayoutY
          ? (event) => {
              onLayoutY(event.nativeEvent.layout.y);
            }
          : undefined
      }
    >
      <Text style={[styles.sectionTitle, { color: theme.colors.mutedForeground }]}>{title}</Text>
      <View
        style={[
          styles.card,
          {
            backgroundColor: theme.colors.card,
            borderColor: theme.colors.border,
            borderRadius: theme.radii.card,
            borderWidth: theme.borderWidth,
          },
        ]}
      >
        {rows.map((row, index) => (
          <InfoRow
            key={row.key}
            label={row.label}
            value={row.value}
            valueColor={row.valueColor}
            numberOfLines={row.numberOfLines}
            isLast={index === rows.length - 1}
          />
        ))}
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 8 },
  sectionTitle: { fontSize: 14, lineHeight: 20, fontWeight: "600", paddingHorizontal: 4 },
  card: { borderRadius: 14, borderWidth: 1, padding: 16, gap: 12 },
});

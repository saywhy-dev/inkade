import { useInkadeTranslation } from "@inkade/i18n";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MobileBottomSheet } from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { UiSkinId } from "../../theme/tokens.ts";
import { SkinSwatchGraphic } from "./AppearanceSwatches.tsx";
import { buildSkinSwatchPreviews } from "./settings-helpers.ts";

export interface SkinPickerSheetProps {
  readonly visible: boolean;
  readonly selectedSkinId: UiSkinId;
  readonly onSelectSkin: (skinId: UiSkinId) => void;
  readonly onClose: () => void;
}

/**
 * Bottom sheet listing all 10 Control UI skins with distinctive multi-element visual swatches.
 */
export function SkinPickerSheet({
  visible,
  selectedSkinId,
  onSelectSkin,
  onClose,
}: SkinPickerSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const swatches = useMemo(() => buildSkinSwatchPreviews(theme.isDark), [theme.isDark]);

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      detent="tall"
      testID="settings-skin-sheet"
      title={t("mobile.settings.skin")}
      subtitle={t("settings.uiSkinTitle")}
    >
      <View style={styles.list}>
        {swatches.map((swatch, index) => {
          const isSelected = swatch.id === selectedSkinId;
          const isLast = index === swatches.length - 1;

          return (
            <View key={swatch.id}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t(swatch.nameKey)}
                accessibilityState={{ selected: isSelected }}
                onPress={() => {
                  void triggerSelectionHaptic(hapticsEnabled);
                  onSelectSkin(swatch.id);
                  onClose();
                }}
                style={({ pressed }) => {
                  let rowBg = "transparent";
                  if (pressed) {
                    rowBg = theme.colors.subtleSurface;
                  } else if (isSelected) {
                    rowBg = theme.colors.actionTintSubtle;
                  }
                  return [
                    styles.row,
                    {
                      backgroundColor: rowBg,
                      borderRadius: theme.radii.control,
                    },
                  ];
                }}
              >
                <SkinSwatchGraphic swatch={swatch} compact />

                <View style={styles.rowText}>
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={1.25}
                    style={[
                      styles.skinName,
                      {
                        color: isSelected
                          ? theme.colors.actionTint
                          : theme.colors.foreground,
                      },
                    ]}
                  >
                    {t(swatch.nameKey)}
                  </Text>
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={1.25}
                    style={[styles.skinTag, { color: theme.colors.mutedForeground }]}
                  >
                    {t(swatch.tagKey)}
                  </Text>
                </View>

                {isSelected ? (
                  <CheckCircleIcon size={22} color={theme.colors.actionTint} />
                ) : null}
              </Pressable>

              {!isLast ? (
                <View
                  style={[
                    styles.rowDivider,
                    { backgroundColor: theme.colors.hairline },
                  ]}
                />
              ) : null}
            </View>
          );
        })}
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: 2,
    paddingBottom: 18,
  },
  row: {
    minHeight: 62,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 10,
    gap: 12,
  },
  rowDivider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 74,
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  skinName: {
    fontSize: 15.5,
    lineHeight: 20,
    fontWeight: "600",
  },
  skinTag: {
    fontSize: 13,
    lineHeight: 18,
  },
});

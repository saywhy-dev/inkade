import { useInkadeTranslation } from "@inkade/i18n";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MobileBottomSheet } from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { UiSkinId } from "../../theme/tokens.ts";
import { buildSkinSwatchPreviews } from "./settings-helpers.ts";

export interface SkinPickerSheetProps {
  readonly visible: boolean;
  readonly selectedSkinId: UiSkinId;
  readonly onSelectSkin: (skinId: UiSkinId) => void;
  readonly onClose: () => void;
}

/**
 * Bottom sheet listing all 10 Control UI skins with semantic surface/border/radius preview swatches.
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
      title={t("mobile.settings.skin")}
      subtitle={t("settings.uiSkinTitle")}
    >
      <View style={styles.list}>
        {swatches.map((swatch) => {
          const isSelected = swatch.id === selectedSkinId;
          const swatchRadius = Math.round(8 * Math.max(0, swatch.radiusScale));
          const innerRadius = Math.round(4 * Math.max(0, swatch.radiusScale));

          return (
            <Pressable
              key={swatch.id}
              accessibilityRole="button"
              accessibilityLabel={t(swatch.nameKey)}
              accessibilityState={{ selected: isSelected }}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                onSelectSkin(swatch.id);
                onClose();
              }}
              style={({ pressed }) => [
                styles.row,
                {
                  backgroundColor: isSelected ? theme.colors.subtle : theme.colors.card,
                  borderColor: isSelected ? theme.colors.primary : theme.colors.border,
                  borderWidth: theme.borderWidth,
                  borderRadius: theme.radii.control,
                  opacity: pressed ? 0.82 : 1,
                },
              ]}
            >
              <View
                style={[
                  styles.swatchOuter,
                  {
                    backgroundColor: swatch.ground,
                    borderColor: swatch.border,
                    borderRadius: swatchRadius,
                  },
                ]}
              >
                <View
                  style={[
                    styles.swatchInner,
                    {
                      backgroundColor: swatch.card,
                      borderColor: swatch.border,
                      borderRadius: innerRadius,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.swatchBar,
                      { backgroundColor: swatch.foreground },
                    ]}
                  />
                  <View
                    style={[
                      styles.swatchBarShort,
                      { backgroundColor: swatch.foreground },
                    ]}
                  />
                </View>
              </View>

              <View style={styles.rowText}>
                <Text
                  numberOfLines={1}
                  style={[styles.skinName, { color: theme.colors.foreground }]}
                >
                  {t(swatch.nameKey)}
                </Text>
                <Text
                  numberOfLines={1}
                  style={[styles.skinTag, { color: theme.colors.mutedForeground }]}
                >
                  {t(swatch.tagKey)}
                </Text>
              </View>

              {isSelected ? <CheckCircleIcon size={22} color={theme.colors.primary} /> : null}
            </Pressable>
          );
        })}
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: 10,
    paddingBottom: 18,
  },
  row: {
    minHeight: 62,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 12,
  },
  swatchOuter: {
    width: 44,
    height: 36,
    padding: 4,
    borderWidth: 1,
    justifyContent: "center",
  },
  swatchInner: {
    flex: 1,
    borderWidth: 1,
    padding: 4,
    justifyContent: "center",
    gap: 3,
  },
  swatchBar: {
    height: 3,
    width: "80%",
    borderRadius: 1.5,
  },
  swatchBarShort: {
    height: 3,
    width: "52%",
    borderRadius: 1.5,
    opacity: 0.45,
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
    lineHeight: 17,
  },
});

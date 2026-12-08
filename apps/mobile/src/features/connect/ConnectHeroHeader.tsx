import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export function ConnectHeroHeader(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const { pageTitle, bodySecondary, caption } = theme.typography;

  return (
    <View style={styles.hero}>
      <View
        style={[
          styles.brandBadge,
          { backgroundColor: theme.colors.actionTintSubtle, borderRadius: theme.radii.control },
        ]}
      >
        <Text
          maxFontSizeMultiplier={caption.maxFontSizeMultiplier}
          style={[
            styles.brandBadgeText,
            {
              color: theme.colors.actionTint,
              fontSize: caption.fontSize,
              lineHeight: caption.lineHeight,
            },
          ]}
        >
          {t("common.appName")}
        </Text>
      </View>
      <Text
        maxFontSizeMultiplier={pageTitle.maxFontSizeMultiplier}
        style={[
          styles.title,
          {
            color: theme.colors.foreground,
            fontSize: pageTitle.fontSize,
            lineHeight: pageTitle.lineHeight,
            fontWeight: pageTitle.fontWeight,
          },
        ]}
      >
        {t("mobile.connect.title")}
      </Text>
      <Text
        maxFontSizeMultiplier={bodySecondary.maxFontSizeMultiplier}
        style={[
          styles.subtitle,
          {
            color: theme.colors.mutedForeground,
            fontSize: bodySecondary.fontSize,
            lineHeight: bodySecondary.lineHeight,
          },
        ]}
      >
        {t("mobile.connect.subtitle")}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  hero: { gap: 10 },
  brandBadge: {
    alignSelf: "flex-start",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
  },
  brandBadgeText: { fontSize: 13, lineHeight: 18, fontWeight: "700", letterSpacing: 0.3 },
  title: { fontSize: 28, lineHeight: 34, fontWeight: "700", letterSpacing: -0.4 },
  subtitle: { fontSize: 14.5, lineHeight: 20 },
});

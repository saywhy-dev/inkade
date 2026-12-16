import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { MobileBadge } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export function ConnectHeroHeader(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const { pageTitle, bodySecondary } = theme.typography;

  return (
    <View style={styles.hero}>
      <MobileBadge
        tone="accent"
        size="md"
        rounded="control"
        label={t("common.appName")}
      />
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
  title: { fontSize: 28, lineHeight: 34, fontWeight: "700", letterSpacing: -0.4 },
  subtitle: { fontSize: 14.5, lineHeight: 20 },
});

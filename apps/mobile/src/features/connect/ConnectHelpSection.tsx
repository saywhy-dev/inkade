import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { AltArrowUpIcon } from "@solar-icons/react-native/linear/alt-arrow-up";
import { InfoCircleIcon } from "@solar-icons/react-native/linear/info-circle";
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

/**
 * Collapsible technical help section tucked below the primary connect form so
 * emulator networking, Keychain storage, and protocol debugging details never
 * crowd the first screen.
 */
export function ConnectHelpSection(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const [expanded, setExpanded] = useState(false);
  const { bodySecondary, caption } = theme.typography;

  return (
    <View
      testID="connect-help-section"
      style={[
        styles.container,
        {
          backgroundColor: theme.colors.subtleSurface,
          borderRadius: theme.radii.control,
          borderColor: theme.colors.hairline,
        },
      ]}
    >
      <Pressable
        testID="connect-help-toggle"
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((prev) => !prev)}
        style={styles.header}
      >
        <View style={styles.headerLeft}>
          <InfoCircleIcon size={16} color={theme.colors.statusIconForeground} />
          <Text
            maxFontSizeMultiplier={bodySecondary.maxFontSizeMultiplier}
            style={[
              styles.title,
              {
                color: theme.colors.foreground,
                fontSize: bodySecondary.fontSize,
                lineHeight: bodySecondary.lineHeight,
              },
            ]}
          >
            {t("mobile.connect.helpSectionTitle")}
          </Text>
        </View>
        {expanded ? (
          <AltArrowUpIcon size={16} color={theme.colors.statusIconForeground} />
        ) : (
          <AltArrowDownIcon size={16} color={theme.colors.statusIconForeground} />
        )}
      </Pressable>

      {expanded ? (
        <View testID="connect-help-content" style={styles.body}>
          <Text
            maxFontSizeMultiplier={caption.maxFontSizeMultiplier}
            style={[
              styles.item,
              {
                color: theme.colors.mutedForeground,
                fontSize: caption.fontSize,
                lineHeight: caption.lineHeight,
              },
            ]}
          >
            {t("mobile.connect.serverUrlHint")}
          </Text>
          <Text
            maxFontSizeMultiplier={caption.maxFontSizeMultiplier}
            style={[
              styles.item,
              {
                color: theme.colors.mutedForeground,
                fontSize: caption.fontSize,
                lineHeight: caption.lineHeight,
              },
            ]}
          >
            {t("mobile.connect.tokenHint")}
          </Text>
          <Text
            maxFontSizeMultiplier={caption.maxFontSizeMultiplier}
            style={[
              styles.item,
              {
                color: theme.colors.mutedForeground,
                fontSize: caption.fontSize,
                lineHeight: caption.lineHeight,
              },
            ]}
          >
            {t("mobile.connect.helpProtocolNote")}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  header: {
    minHeight: 46,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
  },
  title: {
    fontWeight: "600",
  },
  body: {
    paddingHorizontal: 14,
    paddingBottom: 14,
    gap: 8,
  },
  item: {
    fontWeight: "400",
  },
});

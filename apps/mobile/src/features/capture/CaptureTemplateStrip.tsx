import { useInkadeTranslation } from "@inkade/i18n";
import React, { useId } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";
import { MobileChip } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  CAPTURE_TEMPLATE_IDS,
  CAPTURE_TEMPLATE_LABEL_KEYS,
  type CaptureTemplateId,
} from "./capture-templates.ts";

export interface CaptureTemplateStripProps {
  readonly horizontalPadding?: number | undefined;
  readonly onSelectTemplate: (templateId: CaptureTemplateId) => void;
}

export function CaptureTemplateStrip({
  horizontalPadding = 0,
  onSelectTemplate,
}: CaptureTemplateStripProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const rawId = useId();
  const gradientId = `inkade-capture-template-fade-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  return (
    <View testID="capture-template-strip" style={styles.strip}>
      <Text
        style={[
          styles.title,
          { color: theme.colors.mutedForeground, paddingHorizontal: horizontalPadding },
        ]}
      >
        {t("mobile.capture.templatesTitle")}
      </Text>
      <View style={styles.scrollWrap}>
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="always"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={[
            styles.row,
            { paddingLeft: horizontalPadding, paddingRight: horizontalPadding + 24 },
          ]}
        >
          {CAPTURE_TEMPLATE_IDS.map((templateId) => (
            <MobileChip
              key={templateId}
              testID={`capture-template-${templateId}`}
              label={t(CAPTURE_TEMPLATE_LABEL_KEYS[templateId])}
              onPress={() => onSelectTemplate(templateId)}
            />
          ))}
        </ScrollView>
        <View testID="capture-template-scroll-fade" pointerEvents="none" style={styles.rightFade}>
          <Svg width="100%" height="100%">
            <Defs>
              <LinearGradient id={gradientId} x1="0" y1="0" x2="1" y2="0">
                <Stop offset="0%" stopColor={theme.colors.canvas} stopOpacity="0" />
                <Stop offset="100%" stopColor={theme.colors.canvas} stopOpacity="1" />
              </LinearGradient>
            </Defs>
            <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${gradientId})`} />
          </Svg>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  strip: { gap: 6 },
  title: { fontSize: 12.5, lineHeight: 17, fontWeight: "600", letterSpacing: 0.3 },
  scrollWrap: { position: "relative" },
  row: { flexDirection: "row", gap: 8, paddingVertical: 2 },
  rightFade: { position: "absolute", top: 0, bottom: 0, right: 0, width: 28 },
});

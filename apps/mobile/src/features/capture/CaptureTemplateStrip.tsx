import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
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
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="always"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={[
          styles.row,
          { paddingLeft: horizontalPadding, paddingRight: horizontalPadding + 12 },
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
    </View>
  );
}

const styles = StyleSheet.create({
  strip: { gap: 6 },
  title: { fontSize: 12.5, lineHeight: 17, fontWeight: "600", letterSpacing: 0.3 },
  row: { flexDirection: "row", gap: 8, paddingVertical: 2 },
});

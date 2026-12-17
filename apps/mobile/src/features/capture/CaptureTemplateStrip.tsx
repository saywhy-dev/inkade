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
  readonly onSelectTemplate: (templateId: CaptureTemplateId) => void;
}

export function CaptureTemplateStrip({
  onSelectTemplate,
}: CaptureTemplateStripProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <View testID="capture-template-strip" style={styles.strip}>
      <Text style={[styles.title, { color: theme.colors.mutedForeground }]}>
        {t("mobile.capture.templatesTitle")}
      </Text>
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="always"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.row}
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
  strip: { gap: 8 },
  title: { fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
  row: { flexDirection: "row", gap: 8, paddingRight: 12 },
});

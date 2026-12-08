import {
  resolveDocumentDisplayTitle,
  type DocumentKind,
  type DocumentSummary,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { router } from "expo-router";
import React from "react";
import { StyleSheet, View } from "react-native";
import {
  formatDocumentExcerptPreview,
  MobileRow,
  type MobileRowMetaItem,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../../theme/tokens.ts";
import { buildDocumentMetaSignals } from "./library-helpers.ts";

export interface LibraryDocumentRowProps {
  readonly doc: DocumentSummary;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly kindLabels: Readonly<Record<DocumentKind, string>>;
  readonly locale: string;
  readonly hapticsEnabled: boolean;
}

export function LibraryDocumentRow({
  doc,
  spaceById,
  kindLabels,
  locale,
  hapticsEnabled,
}: LibraryDocumentRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  useMobileTheme();

  const title = resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"));
  const cleanedSubtitle = formatDocumentExcerptPreview(doc.excerpt, title);
  const signals = buildDocumentMetaSignals(doc, {
    spaceById,
    resolveColor: resolveSpaceColor,
    kindLabels,
    locale,
  });

  const meta: MobileRowMetaItem[] = signals.map((sig) => ({
    key: sig.key,
    label: sig.label,
    icon: sig.dotColor ? (
      <View style={[styles.spaceDot, { backgroundColor: sig.dotColor }]} />
    ) : undefined,
  }));

  return (
    <MobileRow
      testID={`library-doc-row-${doc.id}`}
      density="card"
      title={title}
      subtitle={cleanedSubtitle}
      meta={meta}
      onPress={() => {
        void triggerSelectionHaptic(hapticsEnabled);
        router.push(`/doc/${doc.id}`);
      }}
    />
  );
}

const styles = StyleSheet.create({
  spaceDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
});

import {
  extractSourceDomain,
  isSafeExternalUrl,
  resolveDocumentDisplayTitle,
  stripLeadingDuplicateTitle,
  type DocumentSummary,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeDocument } from "@inkade/sdk/react";
import { ArchiveDownIcon } from "@solar-icons/react-native/linear/archive-down";
import { LinkRoundIcon } from "@solar-icons/react-native/linear/link-round";
import { PenNewSquareIcon } from "@solar-icons/react-native/linear/pen-new-square";
import React from "react";
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import {
  MobileBottomSheet,
  MobileChip,
  NativeRichText,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface ClipReaderSheetProps {
  readonly clip: DocumentSummary | null;
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly onEdit: (clip: DocumentSummary) => void;
  readonly onArchive: (clip: DocumentSummary) => void;
}

export function ClipReaderSheet({
  clip,
  visible,
  onClose,
  onEdit,
  onArchive,
}: ClipReaderSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const docQuery = useInkadeDocument(clip?.id, {
    enabled: Boolean(clip && visible),
  });

  if (!clip) {
    return (
      <MobileBottomSheet visible={false} onClose={onClose} detent="tall">
        <View />
      </MobileBottomSheet>
    );
  }

  const fullDoc = docQuery.data;
  const title = resolveDocumentDisplayTitle(
    fullDoc ?? clip,
    t("document.untitledPlaceholder"),
  );
  const sourceUrl = fullDoc?.sourceUrl ?? clip.sourceUrl;
  const safeSourceUrl = sourceUrl && isSafeExternalUrl(sourceUrl) ? sourceUrl : null;
  const sourceDomain = extractSourceDomain(safeSourceUrl);
  const tags = (fullDoc?.tags ?? clip.tags).slice(0, 4);
  const rawMarkdown = fullDoc?.contentMarkdown ?? clip.excerpt ?? "";
  const bodyMarkdown = stripLeadingDuplicateTitle(rawMarkdown, title);

  const handleOpenOriginal = (): void => {
    if (!safeSourceUrl) return;
    void triggerSelectionHaptic(hapticsEnabled);
    void Linking.openURL(safeSourceUrl).catch(() => {
      /* External browser open is best-effort on mobile */
    });
  };

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      detent="tall"
      title={title}
      subtitle={sourceDomain ?? t("mobile.inbox.readClip")}
      testID="inbox-clip-reader-sheet"
      footer={
        <View style={styles.footerRow}>
          <Pressable
            testID="clip-reader-archive-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.inbox.swipeArchive")}
            onPress={() => {
              onClose();
              onArchive(clip);
            }}
            style={({ pressed }) => [
              styles.secondaryBtn,
              {
                backgroundColor: theme.colors.card,
                borderColor: theme.colors.border,
                borderWidth: theme.borderWidth,
                borderRadius: theme.radii.control,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <ArchiveDownIcon size={18} color={theme.colors.foreground} />
            <Text
              maxFontSizeMultiplier={1.25}
              style={[styles.btnLabel, { color: theme.colors.foreground }]}
            >
              {t("mobile.inbox.swipeArchive")}
            </Text>
          </Pressable>

          <Pressable
            testID="clip-reader-edit-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.common.edit")}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              onClose();
              onEdit(clip);
            }}
            style={({ pressed }) => [
              styles.primaryBtn,
              {
                backgroundColor: theme.colors.primary,
                borderRadius: theme.radii.control,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <PenNewSquareIcon size={18} color={theme.colors.onPrimary} />
            <Text
              maxFontSizeMultiplier={1.25}
              style={[styles.btnLabel, { color: theme.colors.onPrimary }]}
            >
              {t("mobile.common.edit")}
            </Text>
          </Pressable>
        </View>
      }
    >
      <View style={styles.body}>
        {safeSourceUrl || tags.length > 0 ? (
          <View style={styles.chipsWrap}>
            {safeSourceUrl ? (
              <MobileChip
                testID="clip-reader-source-chip"
                label={sourceDomain ?? t("mobile.inbox.openOriginal")}
                tone="accent"
                icon={<LinkRoundIcon size={15} color={theme.colors.subtleText} />}
                onPress={handleOpenOriginal}
              />
            ) : null}
            {tags.map((tag) => (
              <MobileChip key={tag} label={`#${tag}`} />
            ))}
          </View>
        ) : null}

        {docQuery.isPending && !bodyMarkdown ? (
          <View style={styles.loadingWrap}>
            <ActivityIndicator color={theme.colors.primary} />
          </View>
        ) : null}

        {bodyMarkdown.trim().length > 0 ? (
          <View
            style={[
              styles.readerPaper,
              {
                backgroundColor: theme.colors.paper.background,
                borderColor: theme.colors.paper.border,
                borderWidth: theme.borderWidth,
                borderRadius: theme.radii.card,
              },
            ]}
          >
            <NativeRichText markdown={bodyMarkdown} usePaperPalette selectable />
          </View>
        ) : null}
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: {
    gap: 14,
    paddingBottom: 18,
  },
  chipsWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  loadingWrap: {
    paddingVertical: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  readerPaper: {
    padding: 16,
  },
  footerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  secondaryBtn: {
    flex: 1,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingHorizontal: 14,
  },
  primaryBtn: {
    flex: 1.3,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingHorizontal: 16,
  },
  btnLabel: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
  },
});

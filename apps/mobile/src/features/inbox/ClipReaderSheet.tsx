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
import { ClockCircleIcon } from "@solar-icons/react-native/linear/clock-circle";
import { LinkRoundIcon } from "@solar-icons/react-native/linear/link-round";
import { MoveToFolderIcon } from "@solar-icons/react-native/linear/move-to-folder";
import { SquareArrowRightUpIcon } from "@solar-icons/react-native/linear/square-arrow-right-up";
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
  readonly onArchive: (clip: DocumentSummary) => void;
  readonly onReadLater: (clip: DocumentSummary) => void;
  readonly onMoveSpace: (clip: DocumentSummary) => void;
  readonly onOpenFullDoc: (clip: DocumentSummary) => void;
}

export function ClipReaderSheet({
  clip,
  visible,
  onClose,
  onArchive,
  onReadLater,
  onMoveSpace,
  onOpenFullDoc,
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
      subtitle={safeSourceUrl ? undefined : t("mobile.inbox.readClip")}
      testID="inbox-clip-reader-sheet"
      footer={
        <View testID="clip-reader-triage-dock" style={styles.triageDock}>
          <Pressable
            testID="clip-reader-archive-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.inbox.swipeArchive")}
            onPress={() => {
              onClose();
              onArchive(clip);
            }}
            style={({ pressed }) => [
              styles.dockBtn,
              {
                backgroundColor: theme.colors.card,
                borderColor: theme.colors.border,
                borderWidth: theme.borderWidth,
                borderRadius: theme.radii.control,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <ArchiveDownIcon size={20} color={theme.colors.success} />
            <Text
              numberOfLines={2}
              maxFontSizeMultiplier={1.15}
              style={[styles.dockLabel, { color: theme.colors.foreground }]}
            >
              {t("mobile.inbox.swipeArchive")}
            </Text>
          </Pressable>

          <Pressable
            testID="clip-reader-later-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.inbox.triageLater")}
            onPress={() => {
              onClose();
              onReadLater(clip);
            }}
            style={({ pressed }) => [
              styles.dockBtn,
              {
                backgroundColor: theme.colors.card,
                borderColor: theme.colors.border,
                borderWidth: theme.borderWidth,
                borderRadius: theme.radii.control,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <ClockCircleIcon size={20} color={theme.colors.warning} />
            <Text
              numberOfLines={2}
              maxFontSizeMultiplier={1.15}
              style={[styles.dockLabel, { color: theme.colors.foreground }]}
            >
              {t("mobile.inbox.triageLater")}
            </Text>
          </Pressable>

          <Pressable
            testID="clip-reader-move-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.inbox.triageMoveSpace")}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              onClose();
              onMoveSpace(clip);
            }}
            style={({ pressed }) => [
              styles.dockBtn,
              {
                backgroundColor: theme.colors.card,
                borderColor: theme.colors.border,
                borderWidth: theme.borderWidth,
                borderRadius: theme.radii.control,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <MoveToFolderIcon size={20} color={theme.colors.foreground} />
            <Text
              numberOfLines={2}
              maxFontSizeMultiplier={1.15}
              style={[styles.dockLabel, { color: theme.colors.foreground }]}
            >
              {t("mobile.inbox.triageMoveSpace")}
            </Text>
          </Pressable>

          <Pressable
            testID="clip-reader-full-doc-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.inbox.triageFullDoc")}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              onClose();
              onOpenFullDoc(clip);
            }}
            style={({ pressed }) => [
              styles.dockBtn,
              {
                backgroundColor: theme.colors.primary,
                borderColor: theme.colors.primary,
                borderWidth: theme.borderWidth,
                borderRadius: theme.radii.control,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <SquareArrowRightUpIcon size={20} color={theme.colors.onPrimary} />
            <Text
              numberOfLines={2}
              maxFontSizeMultiplier={1.15}
              style={[styles.dockLabel, { color: theme.colors.onPrimary }]}
            >
              {t("mobile.inbox.triageFullDoc")}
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
          <View style={styles.readerBody}>
            <NativeRichText markdown={bodyMarkdown} usePaperPalette={false} selectable />
          </View>
        ) : null}
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: {
    gap: 14,
    paddingBottom: 12,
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
  readerBody: {
    paddingTop: 2,
  },
  triageDock: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 6,
  },
  dockBtn: {
    flex: 1,
    minWidth: 0,
    minHeight: 56,
    paddingVertical: 8,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  dockLabel: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: "600",
    textAlign: "center",
  },
});

import {
  extractSourceDomain,
  isSafeExternalUrl,
  resolveDocumentDisplayTitle,
  stripLeadingDuplicateTitle,
  type DocumentSummary,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeDocument } from "@inkade/client-runtime";
import { ArchiveDownIcon } from "@solar-icons/react-native/linear/archive-down";
import { ClockCircleIcon } from "@solar-icons/react-native/linear/clock-circle";
import { LinkRoundIcon } from "@solar-icons/react-native/linear/link-round";
import { MoveToFolderIcon } from "@solar-icons/react-native/linear/move-to-folder";
import { NotesIcon } from "@solar-icons/react-native/linear/notes";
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
  readonly onArchiveNote?: ((clip: DocumentSummary) => void) | undefined;
  readonly onReadLater: (clip: DocumentSummary) => void;
  readonly onMoveSpace: (clip: DocumentSummary) => void;
  readonly onOpenFullDoc: (clip: DocumentSummary) => void;
}

interface DockActionItem {
  readonly testID: string;
  readonly label: string;
  readonly icon: React.ReactNode;
  readonly accent?: boolean | undefined;
  readonly onPress: () => void;
}

function ClipReaderTriageDock({
  clip,
  hapticsEnabled,
  onClose,
  onArchive,
  onArchiveNote,
  onReadLater,
  onMoveSpace,
  onOpenFullDoc,
}: {
  readonly clip: DocumentSummary;
  readonly hapticsEnabled: boolean;
  readonly onClose: () => void;
  readonly onArchive: (clip: DocumentSummary) => void;
  readonly onArchiveNote?: ((clip: DocumentSummary) => void) | undefined;
  readonly onReadLater: (clip: DocumentSummary) => void;
  readonly onMoveSpace: (clip: DocumentSummary) => void;
  readonly onOpenFullDoc: (clip: DocumentSummary) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.96;

  const actions: readonly DockActionItem[] = [
    {
      testID: "clip-reader-archive-btn",
      label: t("mobile.inbox.swipeArchive"),
      icon: <ArchiveDownIcon size={20} color={theme.colors.success} />,
      onPress: () => {
        onClose();
        onArchive(clip);
      },
    },
    ...(onArchiveNote
      ? [
          {
            testID: "clip-reader-archive-note-btn",
            label: t("mobile.inbox.leaveArchiveNote"),
            icon: <NotesIcon size={20} color={theme.colors.statusIconForeground} />,
            onPress: () => {
              void triggerSelectionHaptic(hapticsEnabled);
              onClose();
              onArchiveNote(clip);
            },
          },
        ]
      : []),
    {
      testID: "clip-reader-later-btn",
      label: t("mobile.inbox.triageLater"),
      icon: <ClockCircleIcon size={20} color={theme.colors.warning} />,
      onPress: () => {
        onClose();
        onReadLater(clip);
      },
    },
    {
      testID: "clip-reader-move-btn",
      label: t("mobile.inbox.triageMoveSpace"),
      icon: <MoveToFolderIcon size={20} color={theme.colors.statusIconForeground} />,
      onPress: () => {
        void triggerSelectionHaptic(hapticsEnabled);
        onClose();
        onMoveSpace(clip);
      },
    },
    {
      testID: "clip-reader-full-doc-btn",
      label: t("mobile.inbox.triageFullDoc"),
      icon: <SquareArrowRightUpIcon size={20} color={theme.colors.actionTint} />,
      accent: true,
      onPress: () => {
        void triggerSelectionHaptic(hapticsEnabled);
        onClose();
        onOpenFullDoc(clip);
      },
    },
  ];

  return (
    <View testID="clip-reader-triage-dock" style={styles.triageDock}>
      {actions.map((action) => (
        <Pressable
          key={action.testID}
          testID={action.testID}
          accessibilityRole="button"
          accessibilityLabel={action.label}
          onPress={action.onPress}
          style={({ pressed }) => {
            const pressedBg = action.accent
              ? theme.colors.actionTintSubtle
              : theme.colors.subtleSurface;
            return [
              styles.dockBtn,
              {
                borderRadius: theme.radii.control,
                backgroundColor: pressed ? pressedBg : "transparent",
                transform: [{ scale: pressed ? pressScale : 1 }],
              },
            ];
          }}
        >
          {action.icon}
          <Text
            numberOfLines={2}
            maxFontSizeMultiplier={1.15}
            style={[
              styles.dockLabel,
              { color: action.accent ? theme.colors.actionTint : theme.colors.foreground },
            ]}
          >
            {action.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

export function ClipReaderSheet({
  clip,
  visible,
  onClose,
  onArchive,
  onArchiveNote,
  onReadLater,
  onMoveSpace,
  onOpenFullDoc,
}: ClipReaderSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const docQuery = useInkadeDocument(clip?.id, { enabled: Boolean(clip && visible) });

  if (!clip) {
    return (
      <MobileBottomSheet visible={false} onClose={onClose} detent="tall">
        <View />
      </MobileBottomSheet>
    );
  }

  const fullDoc = docQuery.data;
  const title = resolveDocumentDisplayTitle(fullDoc ?? clip, t("document.untitledPlaceholder"));
  const sourceUrl = fullDoc?.sourceUrl ?? clip.sourceUrl;
  const safeSourceUrl = sourceUrl && isSafeExternalUrl(sourceUrl) ? sourceUrl : null;
  const sourceDomain = extractSourceDomain(safeSourceUrl);
  const tags = (fullDoc?.tags ?? clip.tags).slice(0, 4);
  const bodyMarkdown = stripLeadingDuplicateTitle(fullDoc?.contentMarkdown ?? clip.excerpt ?? "", title);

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
        <ClipReaderTriageDock
          clip={clip}
          hapticsEnabled={hapticsEnabled}
          onClose={onClose}
          onArchive={onArchive}
          onArchiveNote={onArchiveNote}
          onReadLater={onReadLater}
          onMoveSpace={onMoveSpace}
          onOpenFullDoc={onOpenFullDoc}
        />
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
                icon={<LinkRoundIcon size={15} color={theme.colors.actionTint} />}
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
            <ActivityIndicator color={theme.colors.actionTint} />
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
  body: { gap: 14, paddingBottom: 12 },
  chipsWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  loadingWrap: { paddingVertical: 32, alignItems: "center", justifyContent: "center" },
  readerBody: { paddingTop: 2 },
  triageDock: { flexDirection: "row", alignItems: "stretch", gap: 6 },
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
  dockLabel: { fontSize: 13, lineHeight: 16, fontWeight: "600", textAlign: "center" },
});

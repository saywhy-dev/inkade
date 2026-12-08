import type {
  DocumentRecord,
  MobileCanvasTocHeading,
  Space,
  SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CopyIcon } from "@solar-icons/react-native/linear/copy";
import { HistoryIcon } from "@solar-icons/react-native/linear/history";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { PinIcon } from "@solar-icons/react-native/linear/pin";
import { PinOffIcon } from "@solar-icons/react-native/linear/pin-off";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import React, { useMemo } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import {
  MOBILE_NATIVE_I18N_KEYS,
  MobileBottomSheet,
  MobileChip,
  MobileEmptyState,
  MobileRow,
} from "../components/native/index.ts";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../theme/tokens.ts";

export {
  computeDocumentInspectorStats,
  DocumentRelationsSheet,
  filterRelatedByHideSameTag,
  MAX_RELATED_RESURFACING_ITEMS,
  type DocumentInspectorStats,
  type DocumentRelationsSheetProps,
  type DocumentRelationsTab,
} from "./DocumentRelationsSheet.tsx";
export {
  DocumentRevisionsSheet,
  type DocumentRevisionsSheetProps,
} from "./DocumentRevisionsSheet.tsx";
export { DocumentTriggerSheet, type DocumentTriggerSheetProps } from "./DocumentTriggerSheet.tsx";
export {
  DocumentTypographySheet,
  type DocumentTypographySheetProps,
} from "./DocumentTypographySheet.tsx";

export interface DocumentTocSheetProps {
  readonly visible: boolean;
  readonly headings: readonly MobileCanvasTocHeading[];
  readonly onSelectHeading: (headingId: string) => void;
  readonly onClose: () => void;
}

export function DocumentTocSheet({
  visible,
  headings,
  onSelectHeading,
  onClose,
}: DocumentTocSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      title={t(MOBILE_NATIVE_I18N_KEYS.doc.tocTitle)}
      detent="half"
      testID="doc-toc-sheet"
    >
      {headings.length === 0 ? (
        <MobileEmptyState compact title={t(MOBILE_NATIVE_I18N_KEYS.doc.tocEmpty)} />
      ) : (
        <View style={styles.edgeToEdge}>
          {headings.map((heading, idx) => {
            const clampedLevel = Math.max(1, Math.min(heading.level, 4));
            const indent = (clampedLevel - 1) * 16;
            let fontWeight: "700" | "600" | "500" = "500";
            let fontSize = 14.5;
            if (clampedLevel === 1) {
              fontWeight = "700";
              fontSize = 16;
            } else if (clampedLevel === 2) {
              fontWeight = "600";
              fontSize = 15.5;
            } else if (clampedLevel === 3) {
              fontWeight = "500";
              fontSize = 15;
            }
            const textColor =
              clampedLevel >= 4 ? theme.colors.mutedForeground : theme.colors.foreground;

            return (
              <MobileRow
                key={`${heading.id}-${idx}`}
                surface="popover"
                title={
                  <Text
                    numberOfLines={2}
                    maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
                    style={{
                      fontSize,
                      lineHeight: Math.round(fontSize * 1.4),
                      fontWeight,
                      color: textColor,
                    }}
                  >
                    {heading.text}
                  </Text>
                }
                accessibilityLabel={heading.text}
                showDivider={idx < headings.length - 1}
                style={{ paddingLeft: theme.spacing.screenX + indent, minHeight: 48 }}
                onPress={() => {
                  void triggerSelectionHaptic(hapticsEnabled);
                  onSelectHeading(heading.id);
                  onClose();
                }}
              />
            );
          })}
        </View>
      )}
    </MobileBottomSheet>
  );
}

export interface DocumentMoreSheetProps {
  readonly visible: boolean;
  readonly document: DocumentRecord;
  readonly spaces: readonly Space[];
  readonly onFindInDoc?: (() => void) | undefined;
  readonly onOpenRevisions?: (() => void) | undefined;
  readonly onChangeSpace: (spaceId: SpaceId) => void;
  readonly onCopyMarkdown: () => void;
  readonly onTogglePin: () => void;
  readonly onTrashDocument: () => void;
  readonly onClose: () => void;
}

function MoreSpaceSelector({
  activeSpaces,
  currentSpaceId,
  onSelectSpace,
}: {
  readonly activeSpaces: readonly Space[];
  readonly currentSpaceId: SpaceId;
  readonly onSelectSpace: (spaceId: SpaceId) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  if (activeSpaces.length === 0) return null;

  return (
    <View style={styles.spaceSection}>
      <Text
        maxFontSizeMultiplier={1.25}
        style={[styles.sectionLabel, { color: theme.colors.mutedForeground }]}
      >
        {t("mobile.capture.spaceLabel")}
      </Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.spaceRow}
      >
        {activeSpaces.map((sp) => (
          <MobileChip
            key={sp.id}
            label={sp.name}
            dotColor={resolveSpaceColor(sp.color)}
            selected={sp.id === currentSpaceId}
            onPress={() => onSelectSpace(sp.id)}
          />
        ))}
      </ScrollView>
    </View>
  );
}

function MoreActionRows({
  document,
  onFindInDoc,
  onOpenRevisions,
  onCopyMarkdown,
  onTogglePin,
  onTrashDocument,
  onClose,
}: Omit<DocumentMoreSheetProps, "visible" | "spaces" | "onChangeSpace">): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <View style={styles.edgeToEdge}>
      {onFindInDoc ? (
        <MobileRow
          testID="doc-more-find-btn"
          surface="popover"
          title={t("mobile.doc.findInDoc")}
          leading={<MagnifierIcon size={20} color={theme.colors.statusIconForeground} />}
          onPress={() => {
            onClose();
            onFindInDoc();
          }}
        />
      ) : null}

      {onOpenRevisions ? (
        <MobileRow
          testID="doc-more-revisions-btn"
          surface="popover"
          title={t("inspector.activityFilterRevisions")}
          leading={<HistoryIcon size={20} color={theme.colors.statusIconForeground} />}
          trailing={
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.15}
              style={[
                styles.versionBadge,
                theme.typography.tabularNums,
                { color: theme.colors.mutedForeground },
              ]}
            >
              {t("common.version", { version: document.version })}
            </Text>
          }
          onPress={() => {
            onClose();
            onOpenRevisions();
          }}
        />
      ) : null}

      <MobileRow
        surface="popover"
        title={t("mobile.offline.copyMarkdownBtn")}
        leading={<CopyIcon size={20} color={theme.colors.statusIconForeground} />}
        onPress={() => {
          onCopyMarkdown();
          onClose();
        }}
      />

      <MobileRow
        surface="popover"
        title={document.pinned ? t("document.unpin") : t("document.pin")}
        leading={
          document.pinned ? (
            <PinOffIcon size={20} color={theme.colors.statusIconForeground} />
          ) : (
            <PinIcon size={20} color={theme.colors.statusIconForeground} />
          )
        }
        onPress={() => {
          onTogglePin();
          onClose();
        }}
      />

      <MobileRow
        surface="popover"
        title={
          <Text
            maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
            style={{
              fontSize: theme.typography.rowTitle.fontSize,
              lineHeight: theme.typography.rowTitle.lineHeight,
              fontWeight: theme.typography.rowTitle.fontWeight,
              color: theme.colors.destructive,
            }}
          >
            {t("document.trashAria")}
          </Text>
        }
        accessibilityLabel={t("document.trashAria")}
        leading={<TrashBinMinimalisticIcon size={20} color={theme.colors.destructive} />}
        showDivider={false}
        onPress={() => {
          onClose();
          onTrashDocument();
        }}
      />
    </View>
  );
}

export function DocumentMoreSheet({
  visible,
  document,
  spaces,
  onFindInDoc,
  onOpenRevisions,
  onChangeSpace,
  onCopyMarkdown,
  onTogglePin,
  onTrashDocument,
  onClose,
}: DocumentMoreSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const activeSpaces = useMemo(() => spaces.filter((sp) => sp.archivedAt === null), [spaces]);

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      title={t(MOBILE_NATIVE_I18N_KEYS.common.moreActions)}
      detent="half"
      testID="doc-more-sheet"
    >
      <View style={styles.moreBody}>
        <MoreSpaceSelector
          activeSpaces={activeSpaces}
          currentSpaceId={document.spaceId}
          onSelectSpace={(spaceId) => {
            if (spaceId !== document.spaceId) onChangeSpace(spaceId);
            onClose();
          }}
        />
        <MoreActionRows
          document={document}
          onFindInDoc={onFindInDoc}
          onOpenRevisions={onOpenRevisions}
          onCopyMarkdown={onCopyMarkdown}
          onTogglePin={onTogglePin}
          onTrashDocument={onTrashDocument}
          onClose={onClose}
        />
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  edgeToEdge: { marginHorizontal: -16 },
  moreBody: { gap: 12 },
  spaceSection: { gap: 8 },
  sectionLabel: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  spaceRow: { gap: 8, paddingRight: 16 },
  versionBadge: { fontSize: 13, lineHeight: 18, fontWeight: "500" },
});

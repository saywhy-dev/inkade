import { useInkadeTranslation } from "@inkade/i18n";
import { CheckCircleIcon } from "@solar-icons/react-native/bold/check-circle";
import { ChecklistMinimalisticIcon } from "@solar-icons/react-native/linear/checklist-minimalistic";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { FolderIcon } from "@solar-icons/react-native/linear/folder";
import { HighlighterIcon } from "@solar-icons/react-native/linear/highlighter";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { MobileBottomSheet, MobileChip, MobileRow } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { LibraryKindFilter, LibrarySortMode, LibraryViewMode } from "./library-helpers.ts";

export interface LibraryViewSheetProps {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly viewMode: LibraryViewMode;
  readonly onSelectViewMode: (next: LibraryViewMode) => void;
  readonly sortMode: LibrarySortMode;
  readonly onSelectSortMode: (next: LibrarySortMode) => void;
  readonly kindFilter: LibraryKindFilter;
  readonly onSelectKindFilter: (next: LibraryKindFilter) => void;
}

const SORT_OPTIONS: readonly {
  readonly value: LibrarySortMode;
  readonly labelKey:
    | "mobile.library.sortUpdated"
    | "mobile.library.sortCreated"
    | "mobile.library.sortTitle";
}[] = [
  { value: "updated", labelKey: "mobile.library.sortUpdated" },
  { value: "created", labelKey: "mobile.library.sortCreated" },
  { value: "title", labelKey: "mobile.library.sortTitle" },
];

const KIND_OPTIONS: readonly {
  readonly value: LibraryKindFilter;
  readonly labelKey:
    | "mobile.library.kindAll"
    | "mobile.library.kindArticle"
    | "mobile.library.kindOutline"
    | "mobile.library.kindClip";
}[] = [
  { value: "all", labelKey: "mobile.library.kindAll" },
  { value: "article", labelKey: "mobile.library.kindArticle" },
  { value: "outline", labelKey: "mobile.library.kindOutline" },
  { value: "clip", labelKey: "mobile.library.kindClip" },
];

function LibraryDocumentFilterSections({
  sortMode,
  kindFilter,
  onSelectSortMode,
  onSelectKindFilter,
}: {
  readonly sortMode: LibrarySortMode;
  readonly kindFilter: LibraryKindFilter;
  readonly onSelectSortMode: (next: LibrarySortMode) => void;
  readonly onSelectKindFilter: (next: LibraryKindFilter) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const labelStyle = [
    styles.sectionLabel,
    {
      fontSize: theme.typography.caption.fontSize,
      lineHeight: theme.typography.caption.lineHeight,
      color: theme.colors.mutedForeground,
    },
  ];

  return (
    <>
      <View style={styles.section}>
        <Text
          maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
          style={labelStyle}
        >
          {t("mobile.common.sort")}
        </Text>
        <View style={styles.chipsWrap}>
          {SORT_OPTIONS.map((opt) => (
            <MobileChip
              key={opt.value}
              testID={`library-sort-${opt.value}`}
              label={t(opt.labelKey)}
              selected={sortMode === opt.value}
              onPress={() => onSelectSortMode(opt.value)}
            />
          ))}
        </View>
      </View>

      <View style={styles.section}>
        <Text
          maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
          style={labelStyle}
        >
          {t("mobile.common.filter")}
        </Text>
        <View style={styles.chipsWrap}>
          {KIND_OPTIONS.map((opt) => (
            <MobileChip
              key={opt.value}
              testID={`library-kind-${opt.value}`}
              label={t(opt.labelKey)}
              selected={kindFilter === opt.value}
              onPress={() => onSelectKindFilter(opt.value)}
            />
          ))}
        </View>
      </View>
    </>
  );
}

export function LibraryViewSheet({
  visible,
  onClose,
  viewMode,
  onSelectViewMode,
  sortMode,
  onSelectSortMode,
  kindFilter,
  onSelectKindFilter,
}: LibraryViewSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  const viewModes: readonly {
    readonly value: LibraryViewMode;
    readonly label: string;
    readonly icon: React.ReactNode;
  }[] = [
    {
      value: "documents",
      label: t("mobile.library.viewDocuments"),
      icon: <DocumentTextIcon size={20} color={theme.colors.statusIconForeground} />,
    },
    {
      value: "projects",
      label: t("mobile.library.viewProjects"),
      icon: <FolderIcon size={20} color={theme.colors.statusIconForeground} />,
    },
    {
      value: "highlights",
      label: t("mobile.library.viewHighlights"),
      icon: <HighlighterIcon size={20} color={theme.colors.statusIconForeground} />,
    },
    {
      value: "tasks",
      label: t("mobile.library.viewTasks"),
      icon: <ChecklistMinimalisticIcon size={20} color={theme.colors.statusIconForeground} />,
    },
    {
      value: "trash",
      label: t("mobile.library.viewTrash"),
      icon: <TrashBinMinimalisticIcon size={20} color={theme.colors.destructive} />,
    },
  ];

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      detent="tall"
      title={t("mobile.common.viewMode")}
      testID="library-view-sheet"
    >
      <View style={styles.body}>
        <View style={[styles.modeList, { marginHorizontal: -theme.spacing.screenX }]}>
          {viewModes.map((mode, idx) => {
            const active = mode.value === viewMode;
            return (
              <MobileRow
                key={mode.value}
                testID={`library-mode-${mode.value}`}
                surface={theme.isDark ? "popover" : "canvas"}
                title={mode.label}
                leading={mode.icon}
                selected={active}
                showDivider={idx < viewModes.length - 1}
                trailing={
                  active ? <CheckCircleIcon size={20} color={theme.colors.actionTint} /> : undefined
                }
                onPress={() => {
                  onSelectViewMode(mode.value);
                  onClose();
                }}
              />
            );
          })}
        </View>
        {viewMode === "documents" ? (
          <LibraryDocumentFilterSections
            sortMode={sortMode}
            kindFilter={kindFilter}
            onSelectSortMode={onSelectSortMode}
            onSelectKindFilter={onSelectKindFilter}
          />
        ) : null}
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 20, paddingBottom: 20 },
  modeList: { overflow: "hidden" },
  section: { gap: 10 },
  sectionLabel: { fontWeight: "700" },
  chipsWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});

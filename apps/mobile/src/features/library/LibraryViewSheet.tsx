import type { DocumentKind, SavedView, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CheckCircleIcon } from "@solar-icons/react-native/bold/check-circle";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { FolderIcon } from "@solar-icons/react-native/linear/folder";
import { HighlighterIcon } from "@solar-icons/react-native/linear/highlighter";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import { useRouter } from "expo-router";
import React, { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  InsetGroup,
  MobileBottomSheet,
  MobileChip,
  MobileRow,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { buildMobileSpaceRoutePath } from "../../shell/deep-link-mapper.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../../theme/tokens.ts";
import {
  formatSavedViewSummary,
  type LibraryKindFilter,
  type LibrarySortMode,
  type LibraryViewMode,
} from "./library-helpers.ts";

export interface LibraryViewSheetProps {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly viewMode: LibraryViewMode;
  readonly onSelectViewMode: (next: LibraryViewMode) => void;
  readonly sortMode: LibrarySortMode;
  readonly onSelectSortMode: (next: LibrarySortMode) => void;
  readonly kindFilter: LibraryKindFilter;
  readonly onSelectKindFilter: (next: LibraryKindFilter) => void;
  readonly activeSpaces?: readonly Space[] | undefined;
  readonly spaceById?: ReadonlyMap<SpaceId, Space> | undefined;
  readonly savedViews?: readonly SavedView[] | undefined;
  readonly hapticsEnabled?: boolean | undefined;
  readonly onPressSavedView?: ((view: SavedView) => void) | undefined;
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
  activeSpaces = [],
  spaceById,
  savedViews = [],
  hapticsEnabled = true,
  onPressSavedView,
}: LibraryViewSheetProps): React.ReactElement {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const rowSurface = theme.isDark ? "elevated" : "canvas";
  const resolvedSpaceById = useMemo(() => {
    if (spaceById) return spaceById;
    return new Map<SpaceId, Space>(activeSpaces.map((sp) => [sp.id, sp]));
  }, [activeSpaces, spaceById]);
  const kindLabels = useMemo<Readonly<Record<DocumentKind, string>>>(
    () => ({
      article: t("mobile.library.kindArticle"),
      outline: t("mobile.library.kindOutline"),
      clip: t("mobile.library.kindClip"),
    }),
    [t],
  );
  const labelStyle = [
    styles.sectionLabel,
    {
      fontSize: theme.typography.caption.fontSize,
      lineHeight: theme.typography.caption.lineHeight,
      color: theme.colors.mutedForeground,
    },
  ];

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
        <InsetGroup surface={theme.isDark ? "elevated" : "canvas"} padding={16}>
          {viewModes.map((mode, idx) => {
            const active = mode.value === viewMode;
            return (
              <MobileRow
                key={mode.value}
                testID={`library-mode-${mode.value}`}
                inset="none"
                surface={theme.isDark ? "elevated" : "canvas"}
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
        </InsetGroup>
        {viewMode === "documents" ? (
          <LibraryDocumentFilterSections
            sortMode={sortMode}
            kindFilter={kindFilter}
            onSelectSortMode={onSelectSortMode}
            onSelectKindFilter={onSelectKindFilter}
          />
        ) : null}
        {savedViews.length > 0 && onPressSavedView ? (
          <View style={styles.section} testID="library-saved-views-section">
            <Text
              maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
              style={labelStyle}
            >
              {t("nav.savedViews")}
            </Text>
            <InsetGroup surface={rowSurface} padding={16} testID="library-saved-views-group">
              {savedViews.map((view, idx) => (
                <MobileRow
                  key={view.id}
                  testID={`library-saved-view-${view.id}`}
                  inset="none"
                  surface={rowSurface}
                  title={view.name}
                  subtitle={formatSavedViewSummary(view, {
                    spaceById: resolvedSpaceById,
                    allSpacesLabel: t("mobile.library.allSpaces"),
                    documentsLabel: t("mobile.library.viewDocuments"),
                    tasksLabel: t("mobile.library.viewTasks"),
                    projectsLabel: t("mobile.projects.title"),
                    kindLabels,
                  })}
                  showDivider={idx < savedViews.length - 1}
                  trailing={
                    <AltArrowRightIcon size={15} color={theme.colors.statusIconForeground} />
                  }
                  onPress={() => {
                    onPressSavedView(view);
                    onClose();
                  }}
                />
              ))}
            </InsetGroup>
          </View>
        ) : null}
        {activeSpaces.length > 0 ? (
          <View style={styles.section} testID="library-spaces-directory-section">
            <Text
              maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
              style={labelStyle}
            >
              {t("nav.spaces")}
            </Text>
            <InsetGroup surface={rowSurface} padding={16} testID="library-spaces-directory">
              {activeSpaces.map((space, idx) => (
                <MobileRow
                  key={space.id}
                  testID={`library-space-dir-${space.id}`}
                  inset="none"
                  surface={rowSurface}
                  title={space.name}
                  leading={
                    <View
                      style={[
                        styles.spaceDotWell,
                        { backgroundColor: resolveSpaceColor(space.color) },
                      ]}
                    />
                  }
                  showDivider={idx < activeSpaces.length - 1}
                  trailing={
                    <AltArrowRightIcon size={15} color={theme.colors.statusIconForeground} />
                  }
                  onPress={() => {
                    void triggerSelectionHaptic(hapticsEnabled);
                    onClose();
                    router.push(buildMobileSpaceRoutePath(space.id));
                  }}
                />
              ))}
            </InsetGroup>
          </View>
        ) : null}
        <View style={styles.section} testID="library-more-section">
          <Text
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={labelStyle}
          >
            {t("mobile.common.moreActions")}
          </Text>
          <InsetGroup surface={rowSurface} padding={16}>
            <MobileRow
              testID="library-mode-trash"
              inset="none"
              surface={rowSurface}
              title={t("mobile.library.viewTrash")}
              leading={<TrashBinMinimalisticIcon size={20} color={theme.colors.destructive} />}
              showDivider={false}
              trailing={<AltArrowRightIcon size={15} color={theme.colors.statusIconForeground} />}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                onClose();
                router.push("/trash");
              }}
            />
          </InsetGroup>
        </View>
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 20, paddingBottom: 20 },
  section: { gap: 10 },
  sectionLabel: { fontWeight: "700" },
  chipsWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  spaceDotWell: { width: 10, height: 10, borderRadius: 5 },
});

import {
  formatRelativeTime,
  resolveDocumentDisplayTitle,
  type DocumentKind,
  type DocumentSummary,
  type SavedView,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { BookmarkIcon } from "@solar-icons/react-native/linear/bookmark";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { FolderIcon } from "@solar-icons/react-native/linear/folder";
import { HistoryIcon } from "@solar-icons/react-native/linear/history";
import { useRouter } from "expo-router";
import React, { useMemo } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import {
  InsetGroup,
  MobileCard,
  MobileProgressBar,
  MobileRow,
  MobileSectionHeader,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import {
  buildMobileDocumentRoutePath,
  buildMobileSpaceRoutePath,
} from "../../shell/deep-link-mapper.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../../theme/tokens.ts";
import {
  formatSavedViewSummary,
  selectJumpBackInDocuments,
} from "./library-helpers.ts";

export interface LibraryLaunchpadHeaderProps {
  readonly documents: readonly DocumentSummary[];
  readonly documentsCount: number;
  readonly activeSpaces: readonly Space[];
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly savedViews: readonly SavedView[];
  readonly readingProgressMap: Readonly<Record<string, number>>;
  readonly kindLabels: Readonly<Record<DocumentKind, string>>;
  readonly hapticsEnabled: boolean;
  readonly onPressSavedView: (view: SavedView) => void;
}

export function LibraryLaunchpadHeader({
  documents,
  documentsCount,
  activeSpaces,
  spaceById,
  savedViews,
  readingProgressMap,
  kindLabels,
  hapticsEnabled,
  onPressSavedView,
}: LibraryLaunchpadHeaderProps): React.ReactElement {
  const router = useRouter();
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const jumpBackInItems = useMemo(
    () => selectJumpBackInDocuments(documents, readingProgressMap),
    [documents, readingProgressMap],
  );

  return (
    <View style={styles.root} testID="library-launchpad-header">
      {jumpBackInItems.length > 0 ? (
        <View style={styles.section} testID="library-jump-back-in">
          <View style={[styles.sectionHeaderWrap, { paddingHorizontal: theme.spacing.screenX }]}>
            <MobileSectionHeader
              title={t("daily.continueLastPrompt")}
              count={jumpBackInItems.length}
              icon={<HistoryIcon size={14} color={theme.colors.statusIconForeground} />}
            />
          </View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={[
              styles.jumpScrollContent,
              { paddingHorizontal: theme.spacing.screenX },
            ]}
          >
            {jumpBackInItems.map((item) => {
              const title = resolveDocumentDisplayTitle(
                item.doc,
                t("document.untitledPlaceholder"),
              );
              const space = spaceById.get(item.doc.spaceId);
              const timeLabel = formatRelativeTime(item.doc.updatedAt, {
                locale: i18n.language,
              });
              return (
                <MobileCard
                  key={item.doc.id}
                  testID={`library-jump-card-${item.doc.id}`}
                  surface="canvas"
                  padding={12}
                  accessibilityLabel={title}
                  style={styles.jumpCard}
                  onPress={() => {
                    void triggerSelectionHaptic(hapticsEnabled);
                    router.push(buildMobileDocumentRoutePath(item.doc.id));
                  }}
                >
                  <Text
                    numberOfLines={2}
                    maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
                    style={[
                      styles.jumpTitle,
                      {
                        color: theme.colors.foreground,
                        fontSize: theme.typography.rowTitle.fontSize,
                        lineHeight: theme.typography.rowTitle.lineHeight,
                      },
                    ]}
                  >
                    {title}
                  </Text>
                  <View style={styles.jumpMetaRow}>
                    {space ? (
                      <View
                        style={[
                          styles.dot,
                          { backgroundColor: resolveSpaceColor(space.color) },
                        ]}
                      />
                    ) : null}
                    <Text
                      numberOfLines={1}
                      maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                      style={[
                        styles.jumpMetaText,
                        {
                          color: theme.colors.mutedForeground,
                          fontSize: theme.typography.caption.fontSize,
                          lineHeight: theme.typography.caption.lineHeight,
                        },
                      ]}
                    >
                      {space ? `${space.name} · ${timeLabel}` : `${kindLabels[item.doc.kind]} · ${timeLabel}`}
                    </Text>
                  </View>
                  {item.readingProgress > 0 ? (
                    <MobileProgressBar
                      testID={`library-jump-progress-${item.doc.id}`}
                      value={item.readingProgress}
                      height={3}
                    />
                  ) : null}
                </MobileCard>
              );
            })}
          </ScrollView>
        </View>
      ) : null}

      {savedViews.length > 0 ? (
        <View style={styles.section} testID="library-saved-views-section">
          <View style={[styles.sectionHeaderWrap, { paddingHorizontal: theme.spacing.screenX }]}>
            <MobileSectionHeader
              title={t("nav.savedViews")}
              count={savedViews.length}
              icon={<BookmarkIcon size={14} color={theme.colors.statusIconForeground} />}
            />
          </View>
          <InsetGroup surface="canvas" inset="screen" testID="library-saved-views-group">
            {savedViews.map((view, idx) => (
              <MobileRow
                key={view.id}
                testID={`library-saved-view-${view.id}`}
                inset="none"
                surface="canvas"
                title={view.name}
                subtitle={formatSavedViewSummary(view, {
                  spaceById,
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
                onPress={() => onPressSavedView(view)}
              />
            ))}
          </InsetGroup>
        </View>
      ) : null}

      {activeSpaces.length > 0 ? (
        <View style={styles.section} testID="library-spaces-directory-section">
          <View style={[styles.sectionHeaderWrap, { paddingHorizontal: theme.spacing.screenX }]}>
            <MobileSectionHeader
              title={t("nav.spaces")}
              count={activeSpaces.length}
              icon={<FolderIcon size={14} color={theme.colors.statusIconForeground} />}
            />
          </View>
          <InsetGroup surface="canvas" inset="screen" testID="library-spaces-directory">
            {activeSpaces.map((space, idx) => (
              <MobileRow
                key={space.id}
                testID={`library-space-dir-${space.id}`}
                inset="none"
                surface="canvas"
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
                  router.push(buildMobileSpaceRoutePath(space.id));
                }}
              />
            ))}
          </InsetGroup>
        </View>
      ) : null}

      <View style={[styles.docsHeaderWrap, { paddingHorizontal: theme.spacing.screenX }]}>
        <MobileSectionHeader
          title={t("mobile.library.viewDocuments")}
          count={documentsCount}
          icon={<DocumentTextIcon size={14} color={theme.colors.statusIconForeground} />}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    paddingTop: 4,
    gap: 24,
  },
  section: {
    gap: 10,
  },
  sectionHeaderWrap: {},
  docsHeaderWrap: {
    paddingBottom: 6,
  },
  jumpScrollContent: {
    gap: 10,
  },
  jumpCard: {
    width: 172,
    justifyContent: "space-between",
    gap: 8,
  },
  jumpTitle: {
    fontWeight: "600",
  },
  jumpMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  jumpMetaText: {
    flex: 1,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    flexShrink: 0,
  },
  spaceDotWell: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
});

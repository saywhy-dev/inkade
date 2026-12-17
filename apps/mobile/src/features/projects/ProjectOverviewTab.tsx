import {
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentSummary,
  type LinkId,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type TaskRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeClient,
  useInkadeDocument,
  useInkadeEntityLinks,
  useInkadeProjectMilestones,
  useLocalFirstEntityLinkMutations,
  useLocalFirstProjectMutations,
} from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { FlagIcon } from "@solar-icons/react-native/linear/flag";
import { LinkRoundIcon } from "@solar-icons/react-native/linear/link-round";
import { AddCircleIcon } from "@solar-icons/react-native/linear/add-circle";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import { router } from "expo-router";
import React, { useMemo, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import {
  InsetGroup,
  MobileBadge,
  MobileButton,
  MobileInput,
  MobileRow,
  MobileSectionHeader,
  MobileTaskCheckbox,
} from "../../components/native/index.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../../lib/haptics.ts";
import { buildMobileDocumentRoutePath } from "../../shell/deep-link-mapper.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  buildMilestoneTaskStatsMap,
  selectProjectRelatedDocuments,
} from "./project-helpers.ts";

export interface ProjectOverviewTabProps {
  readonly project: ProjectRecord;
  readonly tasks: readonly TaskRecord[];
  readonly spaceArticles: readonly DocumentSummary[];
}

export function ProjectOverviewTab({
  project,
  tasks,
  spaceArticles,
}: ProjectOverviewTabProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const queryClient = useQueryClient();
  const client = useInkadeClient();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const mainDocQuery = useInkadeDocument(project.descriptionDocId ?? undefined, {
    enabled: Boolean(project.descriptionDocId),
  });
  const milestonesQuery = useInkadeProjectMilestones(project.id);
  const linksQuery = useInkadeEntityLinks({ srcType: "project", srcId: project.id });
  const projectMutations = useLocalFirstProjectMutations();
  const linkMutations = useLocalFirstEntityLinkMutations();

  const [newMilestoneName, setNewMilestoneName] = useState("");
  const [creatingMainDoc, setCreatingMainDoc] = useState(false);

  const milestones = useMemo(
    () =>
      [...(milestonesQuery.data ?? [])].sort((a, b) =>
        a.sortOrder !== b.sortOrder
          ? a.sortOrder - b.sortOrder
          : a.createdAt.localeCompare(b.createdAt),
      ),
    [milestonesQuery.data],
  );

  const { relatedLinks, relatedDocs, bindableDocs } = useMemo(
    () => selectProjectRelatedDocuments(linksQuery.data ?? [], spaceArticles),
    [linksQuery.data, spaceArticles],
  );

  const handleCreateMainDoc = async (): Promise<void> => {
    setCreatingMainDoc(true);
    try {
      const created = await client.documents.create({
        spaceId: project.spaceId,
        kind: "article",
        title: project.name,
        contentMarkdown: `# ${project.name}\n\n`,
      });
      await projectMutations.update.mutateAsync({
        projectId: project.id,
        baseVersion: project.version,
        patch: { descriptionDocId: created.id },
      });
      await linkMutations.create.mutateAsync({
        input: {
          srcType: "project",
          srcId: project.id,
          dstType: "document",
          dstId: created.id,
          relationKind: "relates_to",
        },
      });
      await queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.project(project.id) });
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      router.push(buildMobileDocumentRoutePath(created.id));
    } catch {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: t("projects.mainDocumentCreateFailed"), tone: "error" });
    } finally {
      setCreatingMainDoc(false);
    }
  };

  const handleAddMilestone = async (): Promise<void> => {
    const trimmed = newMilestoneName.trim();
    if (!trimmed) return;
    try {
      await projectMutations.upsertMilestone.mutateAsync({
        projectId: project.id,
        input: { projectId: project.id, name: trimmed, sortOrder: milestones.length },
      });
      setNewMilestoneName("");
      await queryClient.invalidateQueries({
        queryKey: inkadeQueryKeys.projectMilestones(project.id),
      });
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("projects.milestoneCreatedToast"), tone: "success", haptic: "none" });
    } catch {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: t("projects.milestoneActionFailed"), tone: "error" });
    }
  };

  const handleToggleMilestone = async (milestone: ProjectMilestoneRecord): Promise<void> => {
    try {
      await projectMutations.upsertMilestone.mutateAsync({
        projectId: project.id,
        milestoneId: milestone.id,
        input: { completed: milestone.completedAt === null },
      });
      await queryClient.invalidateQueries({
        queryKey: inkadeQueryKeys.projectMilestones(project.id),
      });
      void triggerSelectionHaptic(hapticsEnabled);
    } catch {
      showToast({ message: t("projects.milestoneActionFailed"), tone: "error" });
    }
  };

  const handleRemoveMilestone = async (milestone: ProjectMilestoneRecord): Promise<void> => {
    try {
      await projectMutations.removeMilestone.mutateAsync({
        projectId: project.id,
        milestoneId: milestone.id,
      });
      await queryClient.invalidateQueries({
        queryKey: inkadeQueryKeys.projectMilestones(project.id),
      });
      showToast({ message: t("projects.milestoneDeletedToast"), tone: "success" });
    } catch {
      showToast({ message: t("projects.milestoneActionFailed"), tone: "error" });
    }
  };

  const handleLinkDoc = async (docId: DocumentId): Promise<void> => {
    try {
      await linkMutations.create.mutateAsync({
        input: {
          srcType: "project",
          srcId: project.id,
          dstType: "document",
          dstId: docId,
          relationKind: "relates_to",
        },
      });
      await linksQuery.refetch();
      showToast({ message: t("projects.relatedDocLinkedToast"), tone: "success" });
    } catch {
      showToast({ message: t("projects.relatedDocActionFailed"), tone: "error" });
    }
  };

  const handleUnlinkDoc = async (linkId: LinkId): Promise<void> => {
    try {
      await linkMutations.remove.mutateAsync({ linkId });
      await linksQuery.refetch();
    } catch {
      showToast({ message: t("projects.relatedDocActionFailed"), tone: "error" });
    }
  };

  const milestoneTaskStatsById = useMemo(() => buildMilestoneTaskStatsMap(tasks), [tasks]);
  const mainDoc = mainDocQuery.data;

  return (
    <ScrollView contentContainerStyle={styles.scrollContent} testID="project-overview-scroll">
      <View style={styles.section} testID="project-main-spec-section">
        <View style={{ paddingHorizontal: theme.spacing.screenX }}>
          <MobileSectionHeader
            title={t("mobile.projects.mainSpec")}
            icon={<DocumentTextIcon size={14} color={theme.colors.statusIconForeground} />}
          />
        </View>
        <InsetGroup surface="canvas" inset="screen">
          {mainDoc ? (
            <MobileRow
              testID={`project-main-spec-doc-${mainDoc.id}`}
              inset="none"
              surface="canvas"
              title={resolveDocumentDisplayTitle(mainDoc, t("document.untitledPlaceholder"))}
              subtitle={mainDoc.excerpt || undefined}
              showDivider={false}
              trailing={<AltArrowRightIcon size={15} color={theme.colors.statusIconForeground} />}
              onPress={() => router.push(buildMobileDocumentRoutePath(mainDoc.id))}
            />
          ) : (
            <View style={styles.emptyBlock}>
              <Text
                style={{
                  color: theme.colors.mutedForeground,
                  fontSize: theme.typography.bodySecondary.fontSize,
                  lineHeight: theme.typography.bodySecondary.lineHeight,
                }}
              >
                {t("mobile.projects.mainSpecEmpty")}
              </Text>
              <MobileButton
                testID="project-create-main-spec-btn"
                variant="outline"
                size="compact"
                loading={creatingMainDoc}
                icon={<AddCircleIcon size={15} color={theme.colors.actionTint} />}
                label={t("projects.mainDocumentCreate")}
                onPress={() => void handleCreateMainDoc()}
              />
            </View>
          )}
        </InsetGroup>
      </View>

      <View style={styles.section} testID="project-milestones-section">
        <View style={{ paddingHorizontal: theme.spacing.screenX }}>
          <MobileSectionHeader
            title={t("mobile.projects.milestones")}
            count={milestones.length}
            icon={<FlagIcon size={14} color={theme.colors.statusIconForeground} />}
          />
        </View>
        <InsetGroup surface="canvas" inset="screen">
          {milestones.length === 0 ? (
            <View style={styles.emptyBlock}>
              <Text
                style={{
                  color: theme.colors.mutedForeground,
                  fontSize: theme.typography.bodySecondary.fontSize,
                  lineHeight: theme.typography.bodySecondary.lineHeight,
                }}
              >
                {t("mobile.projects.milestonesEmpty")}
              </Text>
            </View>
          ) : (
            milestones.map((m, idx) => {
              const stats = milestoneTaskStatsById.get(m.id) ?? { total: 0, completed: 0 };
              const meta = stats.total > 0
                ? [
                    {
                      key: "tasks",
                      label: t("projects.milestoneTaskProgress", {
                        completed: stats.completed,
                        total: stats.total,
                      }),
                    },
                  ]
                : undefined;
              return (
                <MobileRow
                  key={m.id}
                  testID={`project-milestone-row-${m.id}`}
                  inset="none"
                  surface="canvas"
                  title={m.name}
                  meta={meta}
                  showDivider={idx < milestones.length - 1}
                  leading={
                    <MobileTaskCheckbox
                      testID={`project-milestone-toggle-${m.id}`}
                      checked={m.completedAt !== null}
                      accessibilityLabel={m.name}
                      onPress={() => void handleToggleMilestone(m)}
                    />
                  }
                  trailing={
                    <View style={styles.milestoneTrailing}>
                      {m.targetDate ? (
                        <MobileBadge label={m.targetDate} size="sm" />
                      ) : null}
                      <MobileButton
                        testID={`project-milestone-delete-${m.id}`}
                        variant="ghost"
                        size="compact"
                        iconOnly
                        accessibilityLabel={t("common.delete")}
                        icon={<TrashBinMinimalisticIcon size={15} color={theme.colors.destructive} />}
                        onPress={() => void handleRemoveMilestone(m)}
                      />
                    </View>
                  }
                />
              );
            })
          )}
          <View
            style={[
              styles.addMilestoneRow,
              { borderTopColor: theme.colors.hairline },
            ]}
          >
            <MobileInput
              testID="project-milestone-input"
              placeholder={t("projects.milestoneAddPlaceholder")}
              value={newMilestoneName}
              onChangeText={setNewMilestoneName}
              style={styles.milestoneInputFlex}
            />
            <MobileButton
              testID="project-milestone-add-btn"
              variant="tonal"
              size="compact"
              disabled={!newMilestoneName.trim()}
              loading={projectMutations.upsertMilestone.isPending}
              label={t("projects.milestoneAddBtn")}
              onPress={() => void handleAddMilestone()}
            />
          </View>
        </InsetGroup>
      </View>

      <View style={styles.section} testID="project-related-docs-section">
        <View style={{ paddingHorizontal: theme.spacing.screenX }}>
          <MobileSectionHeader
            title={t("mobile.projects.relatedDocs")}
            count={relatedDocs.length}
            icon={<LinkRoundIcon size={14} color={theme.colors.statusIconForeground} />}
          />
        </View>
        <InsetGroup surface="canvas" inset="screen">
          {relatedDocs.length === 0 ? (
            <View style={styles.emptyBlock}>
              <Text
                style={{
                  color: theme.colors.mutedForeground,
                  fontSize: theme.typography.bodySecondary.fontSize,
                  lineHeight: theme.typography.bodySecondary.lineHeight,
                }}
              >
                {t("mobile.projects.relatedDocsEmpty")}
              </Text>
            </View>
          ) : (
            relatedDocs.map((doc, idx) => {
              const link = relatedLinks.find((l) => l.dstId === doc.id);
              return (
                <MobileRow
                  key={doc.id}
                  testID={`project-related-doc-${doc.id}`}
                  inset="none"
                  surface="canvas"
                  title={resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"))}
                  showDivider={idx < relatedDocs.length - 1}
                  onPress={() => router.push(buildMobileDocumentRoutePath(doc.id))}
                  trailing={
                    link ? (
                      <MobileButton
                        testID={`project-related-doc-unlink-${doc.id}`}
                        variant="ghost"
                        size="compact"
                        iconOnly
                        accessibilityLabel={t("projects.relatedDocUnlink")}
                        icon={<TrashBinMinimalisticIcon size={15} color={theme.colors.mutedForeground} />}
                        onPress={() => void handleUnlinkDoc(link.id)}
                      />
                    ) : undefined
                  }
                />
              );
            })
          )}
          {bindableDocs.length > 0 ? (
            <View style={[styles.bindRow, { borderTopColor: theme.colors.hairline }]}>
              <MobileButton
                testID="project-related-doc-link-first-btn"
                variant="outline"
                size="compact"
                icon={<AddCircleIcon size={15} color={theme.colors.actionTint} />}
                label={`${t("projects.relatedDocBindPlaceholder")} (${resolveDocumentDisplayTitle(bindableDocs[0]!, t("document.untitledPlaceholder"))})`}
                onPress={() => void handleLinkDoc(bindableDocs[0]!.id)}
              />
            </View>
          ) : null}
        </InsetGroup>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scrollContent: {
    paddingTop: 14,
    paddingBottom: 40,
    gap: 24,
  },
  section: {
    gap: 10,
  },
  emptyBlock: {
    paddingVertical: 14,
    gap: 10,
    alignItems: "flex-start",
  },
  milestoneTrailing: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  addMilestoneRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  milestoneInputFlex: {
    flex: 1,
    minWidth: 0,
  },
  bindRow: {
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    alignItems: "flex-start",
  },
});

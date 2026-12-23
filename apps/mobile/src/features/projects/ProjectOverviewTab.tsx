import {
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentSummary,
  type LinkId,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type TaskRecord,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  ENTITY_LINK_RELATION_KINDS,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeDocument,
  useInkadeEntityLinks,
  useInkadeProjectMilestones,
  useLocalFirstCreateDocument,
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
import { useRouter } from "expo-router";
import React, { useEffect, useMemo, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import {
  ConfirmActionSheet,
  InsetGroup,
  MobileBadge,
  MobileBottomSheet,
  MobileButton,
  MobileInput,
  MobileRow,
  MobileSectionHeader,
  MobileTaskCheckbox,
  useSerialSheetTransition,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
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
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const queryClient = useQueryClient();
  const isLocalOnly = useAppStore((s) => s.sessionMode === "local_only");
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const remoteEnabled = !isLocalOnly && isConnected;
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const mainDocQuery = useInkadeDocument(project.descriptionDocId ?? undefined, {
    enabled: remoteEnabled && Boolean(project.descriptionDocId),
  });
  const milestonesQuery = useInkadeProjectMilestones(project.id, {
    enabled: remoteEnabled,
  });
  const linksQuery = useInkadeEntityLinks(
    { srcType: CORE_ENTITY_TYPES.byKey.Project, srcId: project.id },
    { enabled: remoteEnabled },
  );
  const projectMutations = useLocalFirstProjectMutations();
  const linkMutations = useLocalFirstEntityLinkMutations();
  const createDocumentMutation = useLocalFirstCreateDocument();

  const [newMilestoneName, setNewMilestoneName] = useState("");
  const [creatingMainDoc, setCreatingMainDoc] = useState(false);
  const [pendingDeleteMilestone, setPendingDeleteMilestone] =
    useState<ProjectMilestoneRecord | null>(null);
  const [deletingMilestone, setDeletingMilestone] = useState(false);
  const [milestoneDeleteError, setMilestoneDeleteError] = useState<string | null>(null);
  const [linkDocsSheetOpen, setLinkDocsSheetOpen] = useState(false);
  const [selectedLinkDocIds, setSelectedLinkDocIds] = useState<ReadonlySet<DocumentId>>(
    () => new Set(),
  );
  const [linkingDocs, setLinkingDocs] = useState(false);
  const writeAccess = useMobileWriteAccess({ spaceId: project.spaceId, entityType: "project" });
  let desiredSheet: "delete_milestone" | "link_docs" | null = null;
  if (pendingDeleteMilestone !== null) {
    desiredSheet = "delete_milestone";
  } else if (linkDocsSheetOpen) {
    desiredSheet = "link_docs";
  }
  const activeSheet = useSerialSheetTransition(desiredSheet);

  useEffect(() => {
    setNewMilestoneName("");
    setCreatingMainDoc(false);
    setPendingDeleteMilestone(null);
    setDeletingMilestone(false);
    setMilestoneDeleteError(null);
    setLinkDocsSheetOpen(false);
    setSelectedLinkDocIds(new Set());
    setLinkingDocs(false);
  }, [project.id]);

  const milestones = useMemo(
    () =>
      isLocalOnly
        ? []
        : [...(milestonesQuery.data ?? [])].sort((a, b) =>
            a.sortOrder !== b.sortOrder
              ? a.sortOrder - b.sortOrder
              : a.createdAt.localeCompare(b.createdAt),
          ),
    [isLocalOnly, milestonesQuery.data],
  );

  const { relatedLinks, relatedDocs, bindableDocs } = useMemo(
    () => selectProjectRelatedDocuments(isLocalOnly ? [] : (linksQuery.data ?? []), spaceArticles),
    [isLocalOnly, linksQuery.data, spaceArticles],
  );

  const handleCreateMainDoc = async (): Promise<void> => {
    if (isLocalOnly || !writeAccess.canWrite) return;
    setCreatingMainDoc(true);
    try {
      const { document: created } = await createDocumentMutation.mutateAsync({
        spaceId: project.spaceId,
        kind: DOCUMENT_KINDS.byKey.Article,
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
          srcType: CORE_ENTITY_TYPES.byKey.Project,
          srcId: project.id,
          dstType: CORE_ENTITY_TYPES.byKey.Document,
          dstId: created.id,
          relationKind: ENTITY_LINK_RELATION_KINDS.byKey.RelatesTo,
        },
      });
      await queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.project(project.id) });
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      router.push(buildMobileDocumentRoutePath(created.id));
    } catch (err) {
      const msg = formatErrorMessage(err, t, "projects.mainDocumentCreateFailed");
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: msg, tone: "error" });
    } finally {
      setCreatingMainDoc(false);
    }
  };

  const handleAddMilestone = async (): Promise<void> => {
    const trimmed = newMilestoneName.trim();
    if (isLocalOnly || !trimmed || !writeAccess.canWrite) return;
    try {
      await projectMutations.upsertMilestone.mutateAsync({
        projectId: project.id,
        input: { projectId: project.id, name: trimmed, sortOrder: milestones.length },
      });
      setNewMilestoneName("");
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("projects.milestoneCreatedToast"), tone: "success", haptic: "none" });
    } catch (err) {
      const msg = formatErrorMessage(err, t, "projects.milestoneActionFailed");
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: msg, tone: "error" });
    }
  };

  const handleToggleMilestone = async (milestone: ProjectMilestoneRecord): Promise<void> => {
    if (isLocalOnly || !writeAccess.canWrite) return;
    try {
      await projectMutations.upsertMilestone.mutateAsync({
        projectId: project.id,
        milestoneId: milestone.id,
        input: { completed: milestone.completedAt === null },
      });
      void triggerSelectionHaptic(hapticsEnabled);
    } catch (err) {
      const msg = formatErrorMessage(err, t, "projects.milestoneActionFailed");
      showToast({ message: msg, tone: "error" });
    }
  };

  const handleConfirmRemoveMilestone = async (): Promise<void> => {
    if (isLocalOnly || !pendingDeleteMilestone || !writeAccess.canDelete || deletingMilestone) return;
    const targetMilestone = pendingDeleteMilestone;
    setDeletingMilestone(true);
    setMilestoneDeleteError(null);
    try {
      await projectMutations.removeMilestone.mutateAsync({
        projectId: project.id,
        milestoneId: targetMilestone.id,
      });
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({
        message: t("mobile.projects.milestoneDeletedToast"),
        tone: "success",
        haptic: "none",
      });
      setMilestoneDeleteError(null);
      setPendingDeleteMilestone(null);
    } catch (err) {
      const msg = formatErrorMessage(err, t, "mobile.projects.milestoneDeleteFailed");
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      setMilestoneDeleteError(msg);
      showToast({ message: msg, tone: "error" });
    } finally {
      setDeletingMilestone(false);
    }
  };

  const handleToggleLinkDocSelection = (docId: DocumentId): void => {
    setSelectedLinkDocIds((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
  };

  const handleLinkSelectedDocs = async (): Promise<void> => {
    if (isLocalOnly || !writeAccess.canWrite || selectedLinkDocIds.size === 0 || linkingDocs) return;
    setLinkingDocs(true);
    try {
      for (const docId of selectedLinkDocIds) {
        await linkMutations.create.mutateAsync({
          input: {
            srcType: CORE_ENTITY_TYPES.byKey.Project,
            srcId: project.id,
            dstType: CORE_ENTITY_TYPES.byKey.Document,
            dstId: docId,
            relationKind: ENTITY_LINK_RELATION_KINDS.byKey.RelatesTo,
          },
        });
      }
      await linksQuery.refetch();
      setSelectedLinkDocIds(new Set());
      setLinkDocsSheetOpen(false);
      showToast({ message: t("projects.relatedDocLinkedToast"), tone: "success" });
    } catch (err) {
      const msg = formatErrorMessage(err, t, "projects.relatedDocActionFailed");
      showToast({ message: msg, tone: "error" });
    } finally {
      setLinkingDocs(false);
    }
  };

  const handleUnlinkDoc = async (linkId: LinkId): Promise<void> => {
    if (isLocalOnly || !writeAccess.canWrite) return;
    try {
      await linkMutations.remove.mutateAsync({ linkId });
      await linksQuery.refetch();
    } catch (err) {
      const msg = formatErrorMessage(err, t, "projects.relatedDocActionFailed");
      showToast({ message: msg, tone: "error" });
    }
  };

  const milestoneTaskStatsById = useMemo(() => buildMilestoneTaskStatsMap(tasks), [tasks]);
  const localMainDoc =
    isLocalOnly && project.descriptionDocId
      ? spaceArticles.find((doc) => doc.id === project.descriptionDocId)
      : undefined;
  const mainDoc = isLocalOnly ? localMainDoc : mainDocQuery.data;

  return (
    <>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        testID="project-overview-scroll"
      >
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
              {isLocalOnly || writeAccess.canWrite ? (
                <>
                  {isLocalOnly ? (
                    <Text
                      testID="project-main-spec-local-only-hint"
                      style={{
                        color: theme.colors.mutedForeground,
                        fontSize: theme.typography.caption.fontSize,
                        lineHeight: theme.typography.caption.lineHeight,
                      }}
                    >
                      {t("mobile.doc.localOnlyActionUnsupported")}
                    </Text>
                  ) : null}
                  <MobileButton
                    testID="project-create-main-spec-btn"
                    variant="outline"
                    size="compact"
                    disabled={isLocalOnly}
                    loading={creatingMainDoc}
                    icon={<AddCircleIcon size={15} color={theme.colors.actionTint} />}
                    label={t("projects.mainDocumentCreate")}
                    onPress={() => void handleCreateMainDoc()}
                  />
                </>
              ) : null}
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
                testID={isLocalOnly ? "project-milestones-local-only-hint" : undefined}
                style={{
                  color: theme.colors.mutedForeground,
                  fontSize: theme.typography.bodySecondary.fontSize,
                  lineHeight: theme.typography.bodySecondary.lineHeight,
                }}
              >
                {isLocalOnly
                  ? t("mobile.tasks.milestoneLocalUnavailable")
                  : t("mobile.projects.milestonesEmpty")}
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
                      disabled={isLocalOnly || !writeAccess.canWrite}
                      accessibilityLabel={m.name}
                      onPress={() => void handleToggleMilestone(m)}
                    />
                  }
                  trailing={
                    <View style={styles.milestoneTrailing}>
                      {m.targetDate ? (
                        <MobileBadge label={m.targetDate} size="sm" />
                      ) : null}
                      {writeAccess.canDelete ? (
                        <MobileButton
                          testID={`project-milestone-delete-${m.id}`}
                          variant="ghost"
                          size="compact"
                          iconOnly
                          disabled={isLocalOnly}
                          accessibilityLabel={t("mobile.projects.milestoneDeleteAction")}
                          icon={<TrashBinMinimalisticIcon size={15} color={theme.colors.destructive} />}
                          onPress={() => {
                            if (isLocalOnly) return;
                            setMilestoneDeleteError(null);
                            setPendingDeleteMilestone(m);
                          }}
                        />
                      ) : null}
                    </View>
                  }
                />
              );
            })
          )}
          {isLocalOnly || writeAccess.canWrite ? (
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
                editable={!isLocalOnly}
                onChangeText={setNewMilestoneName}
                style={styles.milestoneInputFlex}
              />
              <MobileButton
                testID="project-milestone-add-btn"
                variant="tonal"
                size="compact"
                disabled={isLocalOnly || !newMilestoneName.trim()}
                loading={projectMutations.upsertMilestone.isPending}
                label={t("projects.milestoneAddBtn")}
                onPress={() => void handleAddMilestone()}
              />
            </View>
          ) : null}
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
                    link && writeAccess.canWrite ? (
                      <MobileButton
                        testID={`project-related-doc-unlink-${doc.id}`}
                        variant="ghost"
                        size="compact"
                        iconOnly
                        disabled={isLocalOnly}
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
          {bindableDocs.length > 0 && (isLocalOnly || writeAccess.canWrite) ? (
            <View style={[styles.bindRow, { borderTopColor: theme.colors.hairline }]}>
              {isLocalOnly ? (
                <Text
                  testID="project-related-docs-local-only-hint"
                  style={{
                    color: theme.colors.mutedForeground,
                    fontSize: theme.typography.caption.fontSize,
                    lineHeight: theme.typography.caption.lineHeight,
                  }}
                >
                  {t("mobile.doc.localOnlyActionUnsupported")}
                </Text>
              ) : null}
              <MobileButton
                testID="project-related-doc-link-first-btn"
                variant="outline"
                size="compact"
                disabled={isLocalOnly}
                icon={<AddCircleIcon size={15} color={theme.colors.actionTint} />}
                label={t("mobile.projects.linkDocsBtn")}
                onPress={() => {
                  if (isLocalOnly) return;
                  setSelectedLinkDocIds(new Set());
                  setLinkDocsSheetOpen(true);
                }}
              />
            </View>
          ) : null}
        </InsetGroup>
      </View>
    </ScrollView>

      <MobileBottomSheet
        visible={activeSheet === "link_docs" && linkDocsSheetOpen}
        title={t("mobile.projects.linkDocsSheetTitle")}
        detent="half"
        testID="project-link-docs-sheet"
        onClose={() => {
          if (!linkingDocs) {
            setLinkDocsSheetOpen(false);
            setSelectedLinkDocIds(new Set());
          }
        }}
        footer={
          <MobileButton
            testID="project-link-docs-confirm-btn"
            variant="primary"
            fullWidth
            loading={linkingDocs}
            disabled={selectedLinkDocIds.size === 0 || linkingDocs}
            label={t("mobile.projects.linkDocsConfirm", { count: selectedLinkDocIds.size })}
            onPress={() => void handleLinkSelectedDocs()}
          />
        }
      >
        <View>
          {bindableDocs.map((doc, idx) => {
            const docTitle = resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"));
            const selected = selectedLinkDocIds.has(doc.id);
            return (
              <MobileRow
                key={doc.id}
                testID={`project-link-doc-option-${doc.id}`}
                inset="none"
                surface="elevated"
                title={docTitle}
                selected={selected}
                showDivider={idx < bindableDocs.length - 1}
                leading={
                  <MobileTaskCheckbox
                    checked={selected}
                    accessibilityLabel={docTitle}
                    onPress={() => handleToggleLinkDocSelection(doc.id)}
                  />
                }
                onPress={() => handleToggleLinkDocSelection(doc.id)}
              />
            );
          })}
        </View>
      </MobileBottomSheet>

      <ConfirmActionSheet
        visible={activeSheet === "delete_milestone" && pendingDeleteMilestone !== null}
        tone="destructive"
        title={t("mobile.projects.milestoneDeleteTitle")}
        description={t("mobile.projects.milestoneDeleteDesc", {
          title: pendingDeleteMilestone?.name ?? "",
        })}
        confirmLabel={t("mobile.projects.milestoneDeleteAction")}
        loading={deletingMilestone}
        errorMessage={milestoneDeleteError}
        testID="project-milestone-delete-confirm-sheet"
        confirmTestID="project-milestone-delete-confirm-btn"
        cancelTestID="project-milestone-delete-cancel-btn"
        onConfirm={handleConfirmRemoveMilestone}
        onClose={() => {
          if (!deletingMilestone) {
            setMilestoneDeleteError(null);
            setPendingDeleteMilestone(null);
          }
        }}
      />
    </>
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

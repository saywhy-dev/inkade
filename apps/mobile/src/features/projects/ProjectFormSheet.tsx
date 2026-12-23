import {
  asWorkspaceId,
  canPerformHardDelete,
  createClientDeterministicId,
  dailyDateSchema,
  ID_PREFIXES,
  ignoreExpectedError,
  projectKeyPrefixSchema,
  type ProjectRecord,
  type ProjectStatus,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useDeleteProjectMutation,
  useLocalFirstProjectMutations,
  useOptionalSyncEngine,
} from "@inkade/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import React, { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { getActiveMobileSyncStores } from "../../api/client.ts";
import {
  ConfirmActionSheet,
  MobileBottomSheet,
  MobileButton,
  MobileChip,
  MobileInput,
  SpacePickerChips,
  useSerialSheetTransition,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
import { useOptionalLocalVaultSession } from "../../providers/MobileSdkSyncProvider.tsx";
import { ensureLocalVaultDefaultSpace } from "../../shell/local-vault-queries.ts";
import { LOCAL_VAULT_WORKSPACE_PLACEHOLDER } from "../../shell/local-vault-normalizers.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { SPACE_COLOR_HEX } from "../../theme/tokens.ts";
import {
  deriveProjectKeyPrefix,
  PROJECT_STATUS_LIST,
  resolveProjectStatusLabelKey,
} from "./project-helpers.ts";

export interface ProjectFormSheetProps {
  readonly visible: boolean;
  readonly mode: "create" | "edit";
  readonly project?: ProjectRecord | undefined;
  readonly spaces: readonly Space[];
  readonly defaultSpaceId?: SpaceId | undefined;
  readonly onClose: () => void;
  readonly onCreated?: ((project: ProjectRecord) => void) | undefined;
  readonly onUpdated?: ((project: ProjectRecord) => void) | undefined;
  readonly onDeleted?: (() => void) | undefined;
}

const COLOR_KEYS = Object.keys(SPACE_COLOR_HEX);

type SpaceColorLabelKey =
  | "mobile.projects.colorIndigo"
  | "mobile.highlights.colorBlue"
  | "mobile.projects.colorTeal"
  | "mobile.highlights.colorEmerald"
  | "mobile.highlights.colorAmber"
  | "mobile.projects.colorOrange"
  | "mobile.highlights.colorRose"
  | "mobile.projects.colorPink"
  | "mobile.comments.colorViolet"
  | "mobile.comments.colorSlate";

const SPACE_COLOR_LABEL_KEYS: Readonly<Record<string, SpaceColorLabelKey>> = {
  indigo: "mobile.projects.colorIndigo",
  blue: "mobile.highlights.colorBlue",
  teal: "mobile.projects.colorTeal",
  emerald: "mobile.highlights.colorEmerald",
  amber: "mobile.highlights.colorAmber",
  orange: "mobile.projects.colorOrange",
  rose: "mobile.highlights.colorRose",
  pink: "mobile.projects.colorPink",
  violet: "mobile.comments.colorViolet",
  slate: "mobile.comments.colorSlate",
};

function resolveSpaceColorLabelKey(colorKey: string): SpaceColorLabelKey {
  return SPACE_COLOR_LABEL_KEYS[colorKey] ?? "mobile.projects.colorIndigo";
}

function buildLocalProjectRecordSnapshot(params: {
  readonly id: ProjectRecord["id"];
  readonly spaceId: SpaceId;
  readonly name: string;
  readonly keyPrefix: string;
  readonly status: ProjectStatus;
  readonly color: string;
  readonly summary: string;
  readonly targetDate: string | null;
  readonly archivedAt: string | null;
  readonly previous?: ProjectRecord | undefined;
  readonly nowIso: string;
}): ProjectRecord {
  const prev = params.previous;
  return {
    id: params.id,
    workspaceId: prev?.workspaceId ?? asWorkspaceId(LOCAL_VAULT_WORKSPACE_PLACEHOLDER),
    spaceId: params.spaceId,
    name: params.name,
    slug: prev?.slug ?? params.id,
    keyPrefix: params.keyPrefix,
    summary: params.summary,
    status: params.status,
    leadId: prev?.leadId ?? null,
    descriptionDocId: prev?.descriptionDocId ?? null,
    guidanceDocId: prev?.guidanceDocId ?? null,
    startDate: prev?.startDate ?? null,
    targetDate: params.targetDate,
    properties: prev?.properties ?? null,
    icon: prev?.icon ?? null,
    color: params.color,
    sortOrder: prev?.sortOrder ?? 0,
    version: (prev?.version ?? 0) + 1,
    archivedAt: params.archivedAt,
    createdAt: prev?.createdAt ?? params.nowIso,
    updatedAt: params.nowIso,
  };
}

export function ProjectFormSheet({
  visible,
  mode,
  project,
  spaces,
  defaultSpaceId,
  onClose,
  onCreated,
  onUpdated,
  onDeleted,
}: ProjectFormSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const queryClient = useQueryClient();
  const syncCtx = useOptionalSyncEngine();
  const isLocalOnly = useAppStore((s) => s.sessionMode === "local_only");
  const localVaultSession = useOptionalLocalVaultSession();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const projectMutations = useLocalFirstProjectMutations();
  const deleteProjectMutation = useDeleteProjectMutation();
  const writeAccess = useMobileWriteAccess({
    spaceId: mode === "edit" ? project?.spaceId : defaultSpaceId,
    entityType: "project",
  });
  const allowHardDelete =
    !isLocalOnly &&
    mode === "edit" &&
    Boolean(project) &&
    writeAccess.canHardDelete &&
    canPerformHardDelete(writeAccess.effectiveSummary, {
      isReadOnly: !writeAccess.isOnline || !writeAccess.isConnected || writeAccess.sessionExpired,
    });

  const [name, setName] = useState("");
  const [keyPrefix, setKeyPrefix] = useState("PRJ");
  const [keyTouched, setKeyTouched] = useState(false);
  const [spaceId, setSpaceId] = useState<SpaceId | undefined>(defaultSpaceId ?? spaces[0]?.id);
  const [status, setStatus] = useState<ProjectStatus>("planned");
  const [color, setColor] = useState("indigo");
  const [summary, setSummary] = useState("");
  const [targetDate, setTargetDate] = useState("");
  const [targetDateError, setTargetDateError] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const initializedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!visible) {
      initializedKeyRef.current = null;
      setArchiveConfirmOpen(false);
      setArchiveError(null);
      setDeleteConfirmOpen(false);
      setDeleteError(null);
      return;
    }
    const nextInitKey =
      mode === "edit" ? `edit:${project?.id ?? "pending"}` : "create";
    if (initializedKeyRef.current === nextInitKey) return;
    initializedKeyRef.current = nextInitKey;

    setErrorText(null);
    setTargetDateError(null);
    setArchiveConfirmOpen(false);
    setArchiveError(null);
    setDeleteConfirmOpen(false);
    setDeleteError(null);
    if (mode === "edit" && project) {
      setName(project.name);
      setKeyPrefix(project.keyPrefix);
      setKeyTouched(true);
      setSpaceId(project.spaceId);
      setStatus(project.status);
      setColor(project.color || "indigo");
      setSummary(project.summary);
      setTargetDate(project.targetDate ?? "");
    } else {
      setName("");
      setKeyPrefix("PRJ");
      setKeyTouched(false);
      setSpaceId(defaultSpaceId ?? spaces[0]?.id);
      setStatus("planned");
      setColor("indigo");
      setSummary("");
      setTargetDate("");
    }
  }, [defaultSpaceId, mode, project, spaces, visible]);

  useEffect(() => {
    if (!visible || mode !== "create" || spaceId) return;
    const fallbackSpace = defaultSpaceId ?? spaces[0]?.id;
    if (fallbackSpace) setSpaceId(fallbackSpace);
  }, [defaultSpaceId, mode, spaceId, spaces, visible]);

  const [localSaving, setLocalSaving] = useState(false);
  const busy =
    localSaving ||
    projectMutations.create.isPending ||
    projectMutations.update.isPending ||
    deleteProjectMutation.isPending;

  let desiredSheet: "form" | "archiveConfirm" | "deleteConfirm" | null = null;
  if (visible) {
    if (deleteConfirmOpen && allowHardDelete) {
      desiredSheet = "deleteConfirm";
    } else if (archiveConfirmOpen && mode === "edit" && Boolean(project)) {
      desiredSheet = "archiveConfirm";
    } else {
      desiredSheet = "form";
    }
  }
  const activeSheet = useSerialSheetTransition(desiredSheet);

  const persistLocalProject = async (args: {
    readonly isCreate: boolean;
    readonly id: ProjectRecord["id"];
    readonly spaceId: SpaceId;
    readonly name: string;
    readonly keyPrefix: string;
    readonly status: ProjectStatus;
    readonly color: string;
    readonly summary: string;
    readonly targetDate: string | null;
    readonly archivedAt: string | null;
    readonly previous?: ProjectRecord | undefined;
  }): Promise<void> => {
    if (!localVaultSession) {
      const msg = t("mobile.offline.errorPermissionDenied");
      setErrorText(msg);
      showToast({ message: msg, tone: "error" });
      return;
    }
    setLocalSaving(true);
    try {
      const nowIso = new Date().toISOString();
      await localVaultSession.writer.upsertProject({
        id: args.id,
        spaceId: args.spaceId,
        name: args.name,
        keyPrefix: args.keyPrefix,
        status: args.status,
        color: args.color,
        summary: args.summary,
        targetDate: args.targetDate,
        archivedAt: args.archivedAt,
        ...(args.isCreate ? { createdAt: nowIso } : {}),
        updatedAt: nowIso,
      });
      const snapshot = buildLocalProjectRecordSnapshot({ ...args, nowIso });
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({
        message: t(args.isCreate ? "mobile.projects.createdToast" : "mobile.projects.updatedToast"),
        tone: "success",
        haptic: "none",
      });
      onClose();
      if (args.isCreate) onCreated?.(snapshot);
      else onUpdated?.(snapshot);
    } catch (err) {
      const msg = formatErrorMessage(
        err,
        t,
        args.isCreate ? "mobile.projects.createFailed" : "mobile.projects.updateFailed",
      );
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: msg, tone: "error" });
    } finally {
      setLocalSaving(false);
    }
  };

  const handleSubmitCreate = async (trimmedName: string, nextTargetDate: string | null): Promise<void> => {
    const normalizedPrefix = keyPrefix.trim().toUpperCase();
    if (!projectKeyPrefixSchema.safeParse(normalizedPrefix).success) {
      setErrorText(t("projects.keyPrefixInvalid"));
      return;
    }
    let targetSpaceId = spaceId ?? spaces[0]?.id;
    if (!targetSpaceId && isLocalOnly && localVaultSession) {
      const ensured = await ensureLocalVaultDefaultSpace(
        localVaultSession,
        t("mobile.localVault.defaultSpaceName"),
      );
      targetSpaceId = ensured.id;
    }
    if (!targetSpaceId) {
      setErrorText(t("validation.required"));
      return;
    }
    if (!writeAccess.canWriteInSpace(targetSpaceId)) {
      const msg = writeAccess.sessionExpired
        ? t("mobile.offline.errorSessionExpired")
        : t("mobile.offline.errorPermissionDenied");
      setErrorText(msg);
      showToast({ message: msg, tone: "error" });
      return;
    }
    setErrorText(null);
    if (isLocalOnly) {
      await persistLocalProject({
        isCreate: true,
        id: createClientDeterministicId(ID_PREFIXES.project),
        spaceId: targetSpaceId,
        name: trimmedName,
        keyPrefix: keyTouched ? normalizedPrefix : deriveProjectKeyPrefix(trimmedName),
        status,
        color,
        summary: summary.trim(),
        targetDate: nextTargetDate,
        archivedAt: null,
      });
      return;
    }
    try {
      const res = await projectMutations.create.mutateAsync({
        input: {
          spaceId: targetSpaceId,
          name: trimmedName,
          ...(keyTouched ? { keyPrefix: normalizedPrefix } : {}),
          status,
          color,
          summary: summary.trim(),
          targetDate: nextTargetDate,
        },
      });
      await queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.projectsPrefix() });
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("mobile.projects.createdToast"), tone: "success", haptic: "none" });
      onClose();
      if (res.project) onCreated?.(res.project);
    } catch (err) {
      const msg = formatErrorMessage(err, t, "mobile.projects.createFailed");
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: msg, tone: "error" });
    }
  };

  const handleSubmit = async (): Promise<void> => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorText(t("mobile.projects.nameRequired"));
      return;
    }
    const trimmedTargetDate = targetDate.trim();
    if (trimmedTargetDate && !dailyDateSchema.safeParse(trimmedTargetDate).success) {
      setTargetDateError(t("daily.invalidDateTitle", { date: trimmedTargetDate }));
      return;
    }
    setTargetDateError(null);
    const nextTargetDate = trimmedTargetDate || null;
    if (mode === "create") {
      await handleSubmitCreate(trimmedName, nextTargetDate);
      return;
    }
    if (!project) return;
    if (!writeAccess.canWrite) {
      const msg = writeAccess.sessionExpired
        ? t("mobile.offline.errorSessionExpired")
        : t("mobile.offline.errorPermissionDenied");
      setErrorText(msg);
      showToast({ message: msg, tone: "error" });
      return;
    }
    setErrorText(null);
    if (isLocalOnly) {
      await persistLocalProject({
        isCreate: false,
        id: project.id,
        spaceId: project.spaceId,
        name: trimmedName,
        keyPrefix: project.keyPrefix,
        status,
        color,
        summary: summary.trim(),
        targetDate: nextTargetDate,
        archivedAt: project.archivedAt,
        previous: project,
      });
      return;
    }
    try {
      const res = await projectMutations.update.mutateAsync({
        projectId: project.id,
        baseVersion: project.version,
        patch: {
          name: trimmedName,
          status,
          color,
          summary: summary.trim(),
          targetDate: nextTargetDate,
        },
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.projectsPrefix() }),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.project(project.id) }),
      ]);
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("mobile.projects.updatedToast"), tone: "success", haptic: "none" });
      onClose();
      if (res.project) onUpdated?.(res.project);
    } catch (err) {
      const msg = formatErrorMessage(err, t, "mobile.projects.updateFailed");
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: msg, tone: "error" });
    }
  };

  const executeArchiveToggle = async (nextArchived: boolean): Promise<void> => {
    if (!project || !writeAccess.canWrite || busy) return;
    setArchiveError(null);
    if (isLocalOnly) {
      if (!localVaultSession) {
        const msg = t("mobile.offline.errorPermissionDenied");
        setArchiveError(msg);
        showToast({ message: msg, tone: "error" });
        return;
      }
      setLocalSaving(true);
      try {
        const nowIso = new Date().toISOString();
        const nextArchivedAt = nextArchived ? nowIso : null;
        await localVaultSession.writer.upsertProject({
          id: project.id,
          spaceId: project.spaceId,
          name: project.name,
          keyPrefix: project.keyPrefix,
          status: project.status,
          color: project.color,
          summary: project.summary,
          targetDate: project.targetDate,
          archivedAt: nextArchivedAt,
          updatedAt: nowIso,
        });
        const updated = buildLocalProjectRecordSnapshot({
          id: project.id,
          spaceId: project.spaceId,
          name: project.name,
          keyPrefix: project.keyPrefix,
          status: project.status,
          color: project.color,
          summary: project.summary,
          targetDate: project.targetDate,
          archivedAt: nextArchivedAt,
          previous: project,
          nowIso,
        });
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({
          message: t(nextArchived ? "projects.archivedToast" : "projects.unarchivedToast"),
          tone: "success",
          haptic: "none",
        });
        setArchiveConfirmOpen(false);
        onClose();
        onUpdated?.(updated);
      } catch (err) {
        const msg = formatErrorMessage(err, t, "mobile.projects.updateFailed");
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        setArchiveError(msg);
        showToast({ message: msg, tone: "error" });
      } finally {
        setLocalSaving(false);
      }
      return;
    }
    try {
      const res = await projectMutations.update.mutateAsync({
        projectId: project.id,
        baseVersion: project.version,
        patch: { archived: nextArchived },
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.projectsPrefix() }),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.project(project.id) }),
      ]);
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({
        message: t(nextArchived ? "projects.archivedToast" : "projects.unarchivedToast"),
        tone: "success",
        haptic: "none",
      });
      setArchiveConfirmOpen(false);
      onClose();
      if (res.project) onUpdated?.(res.project);
    } catch (err) {
      const msg = formatErrorMessage(err, t, "mobile.projects.updateFailed");
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      setArchiveError(msg);
      showToast({ message: msg, tone: "error" });
    }
  };

  const handleConfirmDelete = async (): Promise<void> => {
    if (!project || !allowHardDelete || deleteProjectMutation.isPending) return;
    setDeleteError(null);
    try {
      await deleteProjectMutation.mutateAsync(project.id);
      const replicaCleanupErrors: string[] = [];
      const recordReplicaCleanupError = (step: string, err: unknown): void => {
        const message = err instanceof Error ? err.message : String(err);
        replicaCleanupErrors.push(`${step}: ${message}`);
        console.warn(`[mobile-projects] ${step} failed for ${project.id}`, err);
      };
      if (syncCtx?.replicaStore) {
        try {
          await syncCtx.replicaStore.deleteByRoot("project", project.id);
        } catch (err) {
          recordReplicaCleanupError("syncCtx.replicaStore.deleteByRoot", err);
        }
      }
      try {
        const stores = await getActiveMobileSyncStores();
        if (stores.replicaStore !== syncCtx?.replicaStore) {
          try {
            await stores.replicaStore.deleteByRoot("project", project.id);
          } catch (err) {
            recordReplicaCleanupError("activeStore.replicaStore.deleteByRoot", err);
          }
        }
      } catch (err) {
        recordReplicaCleanupError("getActiveMobileSyncStores", err);
      }
      queryClient.removeQueries({ queryKey: inkadeQueryKeys.project(project.id) });
      if (replicaCleanupErrors.length > 0) {
        await syncCtx?.outboxStore
          ?.appendDiagnostic({
            id: `diag_prj_del_${project.id}_${Date.now()}`,
            timestamp: new Date().toISOString(),
            level: "warn",
            phase: "storage",
            message: `Project ${project.id} deleted on server, but local replica cleanup failed; reconciling.`,
            detail: { projectId: project.id, errors: replicaCleanupErrors },
          })
          .catch((diagErr: unknown) => {
            console.warn("[mobile-projects] failed recording project cleanup diagnostic", diagErr);
          });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() }),
          queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() }),
        ]);
        if (syncCtx?.engine) {
          void syncCtx.engine.syncNow().catch((syncErr: unknown) => {
            // syncNow records cycle failures into engine lastError and diagnostics.
            ignoreExpectedError(syncErr, "optimistic_secondary");
          });
        }
      }
      await queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.projectsPrefix() });
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("projects.deletedToast"), tone: "success", haptic: "none" });
      setDeleteError(null);
      setDeleteConfirmOpen(false);
      onClose();
      onDeleted?.();
    } catch (err) {
      const msg = formatErrorMessage(err, t, "projects.deleteFailed");
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      setDeleteError(msg);
      showToast({ message: msg, tone: "error" });
    }
  };

  return (
    <>
      <MobileBottomSheet
        visible={activeSheet === "form"}
        onClose={onClose}
        detent="tall"
        title={mode === "edit" ? t("mobile.projects.editTitle") : t("mobile.projects.createTitle")}
        testID="project-form-sheet"
        footer={
          <View style={styles.footerStack}>
            <MobileButton
              testID="project-form-submit-btn"
              variant="primary"
              size="lg"
              fullWidth
              loading={busy}
              disabled={!writeAccess.canWrite}
              label={mode === "edit" ? t("mobile.projects.saveBtn") : t("mobile.projects.createBtn")}
              onPress={() => {
                void handleSubmit().catch((err: unknown) => {
                  const msg = formatErrorMessage(
                    err,
                    t,
                    mode === "edit" ? "mobile.projects.updateFailed" : "mobile.projects.createFailed",
                  );
                  void triggerOutcomeHaptic(hapticsEnabled, "error");
                  showToast({ message: msg, tone: "error" });
                });
              }}
            />
            {mode === "edit" && project && writeAccess.canWrite ? (
              <MobileButton
                testID="project-form-archive-btn"
                variant="outline"
                size="md"
                fullWidth
                disabled={busy}
                label={
                  project.archivedAt === null
                    ? t("projects.archiveAction")
                    : t("projects.unarchiveAction")
                }
                onPress={() => {
                  if (project.archivedAt === null) {
                    setArchiveError(null);
                    setArchiveConfirmOpen(true);
                    return;
                  }
                  void executeArchiveToggle(false);
                }}
              />
            ) : null}
            {allowHardDelete ? (
              <View
                style={[
                  styles.destructiveWrap,
                  { borderTopColor: theme.colors.hairline },
                ]}
              >
                <MobileButton
                  testID="project-form-delete-btn"
                  variant="destructive"
                  size="md"
                  fullWidth
                  disabled={busy}
                  icon={<TrashBinMinimalisticIcon size={16} color={theme.colors.destructive} />}
                  label={t("projects.deleteAction")}
                  onPress={() => {
                    setDeleteError(null);
                    setDeleteConfirmOpen(true);
                  }}
                />
              </View>
            ) : null}
          </View>
        }
      >
        <View style={styles.formBody}>
          <MobileInput
            testID="project-form-name-input"
            label={t("mobile.projects.nameLabel")}
            placeholder={t("mobile.projects.namePlaceholder")}
            value={name}
            error={errorText}
            onChangeText={(next) => {
              setName(next);
              if (mode === "create" && !keyTouched) {
                setKeyPrefix(deriveProjectKeyPrefix(next));
              }
              if (errorText) setErrorText(null);
            }}
          />

          {mode === "create" ? (
            <MobileInput
              testID="project-form-prefix-input"
              label={t("mobile.projects.keyPrefixLabel")}
              value={keyPrefix}
              maxLength={8}
              autoCapitalize="characters"
              onChangeText={(next) => {
                setKeyTouched(true);
                setKeyPrefix(next.toUpperCase());
              }}
            />
          ) : null}

          {mode === "create" && spaces.length > 0 ? (
            <SpacePickerChips
              spaces={spaces}
              selectedSpaceId={spaceId}
              onSelect={setSpaceId}
            />
          ) : null}

          <View style={styles.fieldGroup}>
            <Text style={[styles.fieldLabel, { color: theme.colors.foreground }]}>
              {t("mobile.projects.statusLabel")}
            </Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chipsRow}
            >
              {PROJECT_STATUS_LIST.map((item) => (
                <MobileChip
                  key={item}
                  testID={`project-form-status-${item}`}
                  label={t(resolveProjectStatusLabelKey(item))}
                  selected={status === item}
                  onPress={() => setStatus(item)}
                />
              ))}
            </ScrollView>
          </View>

          <View style={styles.fieldGroup}>
            <Text style={[styles.fieldLabel, { color: theme.colors.foreground }]}>
              {t("projects.colorLabel")}
            </Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chipsRow}
            >
              {COLOR_KEYS.map((colorKey) => (
                <MobileChip
                  key={colorKey}
                  testID={`project-form-color-${colorKey}`}
                  label={t(resolveSpaceColorLabelKey(colorKey))}
                  dotColor={SPACE_COLOR_HEX[colorKey]}
                  selected={color === colorKey}
                  onPress={() => setColor(colorKey)}
                />
              ))}
            </ScrollView>
          </View>

          <MobileInput
            testID="project-form-target-date-input"
            label={t("mobile.projects.targetDateLabel")}
            placeholder={t("mobile.projects.targetDateLabel")}
            value={targetDate}
            error={targetDateError}
            onChangeText={(next) => {
              setTargetDate(next);
              if (targetDateError) setTargetDateError(null);
            }}
          />

          <MobileInput
            testID="project-form-summary-input"
            label={t("mobile.projects.summaryLabel")}
            placeholder={t("mobile.projects.summaryPlaceholder")}
            value={summary}
            multiline
            numberOfLines={3}
            onChangeText={setSummary}
          />
        </View>
      </MobileBottomSheet>

      {project ? (
        <ConfirmActionSheet
          visible={activeSheet === "archiveConfirm"}
          testID="project-archive-confirm-sheet"
          confirmTestID="project-archive-confirm-btn"
          cancelTestID="project-archive-cancel-btn"
          tone="warning"
          title={t("mobile.projects.archiveConfirmTitle")}
          description={t("mobile.projects.archiveConfirmDesc", { name: project.name })}
          confirmLabel={t("projects.archiveAction")}
          loading={projectMutations.update.isPending}
          errorMessage={archiveError}
          onConfirm={() => executeArchiveToggle(true)}
          onClose={() => {
            if (!projectMutations.update.isPending) {
              setArchiveError(null);
              setArchiveConfirmOpen(false);
            }
          }}
        />
      ) : null}

      {project ? (
        <ConfirmActionSheet
          visible={activeSheet === "deleteConfirm"}
          testID="project-delete-confirm-sheet"
          confirmTestID="project-delete-confirm-btn"
          cancelTestID="project-delete-cancel-btn"
          tone="destructive"
          title={t("projects.deleteConfirmTitle")}
          description={t("projects.deleteConfirmDesc", { name: project.name })}
          confirmLabel={t("projects.deleteAction")}
          loading={deleteProjectMutation.isPending}
          errorMessage={deleteError}
          onConfirm={handleConfirmDelete}
          onClose={() => {
            if (!deleteProjectMutation.isPending) {
              setDeleteError(null);
              setDeleteConfirmOpen(false);
            }
          }}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  formBody: {
    gap: 14,
    paddingBottom: 16,
  },
  fieldGroup: {
    gap: 8,
  },
  fieldLabel: {
    fontSize: 13.5,
    lineHeight: 19,
    fontWeight: "600",
  },
  chipsRow: {
    flexDirection: "row",
    gap: 8,
  },
  footerStack: {
    gap: 8,
  },
  destructiveWrap: {
    marginTop: 4,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});

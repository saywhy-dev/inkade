import {
  useDeleteProjectMutation,
  useLocalFirstProjectMutations,
  useOptionalSyncEngine,
} from "@inkade/client-runtime";
import {
  canPerformHardDelete,
  createClientDeterministicId,
  dailyDateSchema,
  ID_PREFIXES,
  projectKeyPrefixSchema,
  type ProjectRecord,
  type ProjectStatus,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useSerialSheetTransition } from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
import { useOptionalLocalVaultSession } from "../../providers/MobileSdkSyncProvider.tsx";
import { ensureLocalVaultDefaultSpace } from "../../shell/local-vault-queries.ts";
import { useAppStore } from "../../store/app-store.ts";
import { deriveProjectKeyPrefix } from "./project-helpers.ts";
import {
  buildLocalProjectRecordSnapshot,
  cleanupDeletedProjectReplica,
} from "./ProjectFormSheet.helpers.ts";

export interface UseProjectFormSheetControllerParams {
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

type LocalVaultSession = ReturnType<typeof useOptionalLocalVaultSession>;
type ShowToast = ReturnType<typeof useAppStore.getState>["showToast"];
type TranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

interface PersistLocalProjectArgs {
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
}

async function persistLocalProjectRecord(params: {
  readonly args: PersistLocalProjectArgs;
  readonly localVaultSession: LocalVaultSession;
  readonly hapticsEnabled: boolean;
  readonly showToast: ShowToast;
  readonly t: TranslateFn;
  readonly setLocalSaving: (saving: boolean) => void;
  readonly setErrorText: (msg: string | null) => void;
  readonly onClose: () => void;
  readonly onCreated?: ((project: ProjectRecord) => void) | undefined;
  readonly onUpdated?: ((project: ProjectRecord) => void) | undefined;
}): Promise<void> {
  const { args, localVaultSession, hapticsEnabled, showToast, t, setLocalSaving, setErrorText } =
    params;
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
    params.onClose();
    if (args.isCreate) params.onCreated?.(snapshot);
    else params.onUpdated?.(snapshot);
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
}

async function runLocalArchiveToggle(params: {
  readonly target: ProjectRecord;
  readonly nextArchived: boolean;
  readonly localVaultSession: LocalVaultSession;
  readonly hapticsEnabled: boolean;
  readonly showToast: ShowToast;
  readonly t: TranslateFn;
  readonly setLocalSaving: (saving: boolean) => void;
  readonly setArchiveError: (msg: string | null) => void;
  readonly setArchiveConfirmOpen: (open: boolean) => void;
  readonly onClose: () => void;
  readonly onUpdated?: ((project: ProjectRecord) => void) | undefined;
}): Promise<void> {
  const { target, nextArchived, localVaultSession, hapticsEnabled, showToast, t } = params;
  if (!localVaultSession) {
    const msg = t("mobile.offline.errorPermissionDenied");
    params.setArchiveError(msg);
    showToast({ message: msg, tone: "error" });
    return;
  }
  params.setLocalSaving(true);
  try {
    const nowIso = new Date().toISOString();
    const nextArchivedAt = nextArchived ? nowIso : null;
    await localVaultSession.writer.upsertProject({
      id: target.id,
      spaceId: target.spaceId,
      name: target.name,
      keyPrefix: target.keyPrefix,
      status: target.status,
      color: target.color,
      summary: target.summary,
      targetDate: target.targetDate,
      archivedAt: nextArchivedAt,
      updatedAt: nowIso,
    });
    const updated = buildLocalProjectRecordSnapshot({
      id: target.id,
      spaceId: target.spaceId,
      name: target.name,
      keyPrefix: target.keyPrefix,
      status: target.status,
      color: target.color,
      summary: target.summary,
      targetDate: target.targetDate,
      archivedAt: nextArchivedAt,
      previous: target,
      nowIso,
    });
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    showToast({
      message: t(nextArchived ? "projects.archivedToast" : "projects.unarchivedToast"),
      tone: "success",
      haptic: "none",
    });
    params.setArchiveConfirmOpen(false);
    params.onClose();
    params.onUpdated?.(updated);
  } catch (err) {
    const msg = formatErrorMessage(err, t, "mobile.projects.updateFailed");
    void triggerOutcomeHaptic(hapticsEnabled, "error");
    params.setArchiveError(msg);
    showToast({ message: msg, tone: "error" });
  } finally {
    params.setLocalSaving(false);
  }
}

async function runRemoteProjectCreate(params: {
  readonly spaceId: SpaceId;
  readonly name: string;
  readonly keyTouched: boolean;
  readonly keyPrefix: string;
  readonly status: ProjectStatus;
  readonly color: string;
  readonly summary: string;
  readonly targetDate: string | null;
  readonly createMutation: ReturnType<typeof useLocalFirstProjectMutations>["create"];
  readonly queryClient: QueryClient;
  readonly hapticsEnabled: boolean;
  readonly showToast: ShowToast;
  readonly t: TranslateFn;
  readonly onClose: () => void;
  readonly onCreated?: ((project: ProjectRecord) => void) | undefined;
}): Promise<void> {
  const { hapticsEnabled, showToast, t } = params;
  try {
    const res = await params.createMutation.mutateAsync({
      input: {
        spaceId: params.spaceId,
        name: params.name,
        ...(params.keyTouched ? { keyPrefix: params.keyPrefix } : {}),
        status: params.status,
        color: params.color,
        summary: params.summary,
        targetDate: params.targetDate,
      },
    });
    await params.queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.projectsPrefix() });
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    showToast({ message: t("mobile.projects.createdToast"), tone: "success", haptic: "none" });
    params.onClose();
    if (res.project) params.onCreated?.(res.project);
  } catch (err) {
    const msg = formatErrorMessage(err, t, "mobile.projects.createFailed");
    void triggerOutcomeHaptic(hapticsEnabled, "error");
    showToast({ message: msg, tone: "error" });
  }
}

async function runRemoteProjectUpdate(params: {
  readonly project: ProjectRecord;
  readonly name: string;
  readonly status: ProjectStatus;
  readonly color: string;
  readonly summary: string;
  readonly targetDate: string | null;
  readonly updateMutation: ReturnType<typeof useLocalFirstProjectMutations>["update"];
  readonly queryClient: QueryClient;
  readonly hapticsEnabled: boolean;
  readonly showToast: ShowToast;
  readonly t: TranslateFn;
  readonly onClose: () => void;
  readonly onUpdated?: ((project: ProjectRecord) => void) | undefined;
}): Promise<void> {
  const { project, hapticsEnabled, showToast, t } = params;
  try {
    const res = await params.updateMutation.mutateAsync({
      projectId: project.id,
      baseVersion: project.version,
      patch: {
        name: params.name,
        status: params.status,
        color: params.color,
        summary: params.summary,
        targetDate: params.targetDate,
      },
    });
    await Promise.all([
      params.queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.projectsPrefix() }),
      params.queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.project(project.id) }),
    ]);
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    showToast({ message: t("mobile.projects.updatedToast"), tone: "success", haptic: "none" });
    params.onClose();
    if (res.project) params.onUpdated?.(res.project);
  } catch (err) {
    const msg = formatErrorMessage(err, t, "mobile.projects.updateFailed");
    void triggerOutcomeHaptic(hapticsEnabled, "error");
    showToast({ message: msg, tone: "error" });
  }
}

function useProjectFormFieldsState(params: {
  readonly visible: boolean;
  readonly mode: "create" | "edit";
  readonly project?: ProjectRecord | undefined;
  readonly spaces: readonly Space[];
  readonly defaultSpaceId?: SpaceId | undefined;
}) {
  const { visible, mode, project, spaces, defaultSpaceId } = params;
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
    const nextInitKey = mode === "edit" ? `edit:${project?.id ?? "pending"}` : "create";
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
      if (project.targetDate !== null) setTargetDate(project.targetDate);
      else setTargetDate("");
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

  return {
    name, setName,
    keyPrefix, setKeyPrefix,
    keyTouched, setKeyTouched,
    spaceId, setSpaceId,
    status, setStatus,
    color, setColor,
    summary, setSummary,
    targetDate, setTargetDate,
    targetDateError, setTargetDateError,
    errorText, setErrorText,
    archiveConfirmOpen, setArchiveConfirmOpen,
    archiveError, setArchiveError,
    deleteConfirmOpen, setDeleteConfirmOpen,
    deleteError, setDeleteError,
  };
}

async function runRemoteArchiveToggle(params: {
  readonly project: ProjectRecord;
  readonly nextArchived: boolean;
  readonly updateMutation: ReturnType<typeof useLocalFirstProjectMutations>["update"];
  readonly queryClient: QueryClient;
  readonly hapticsEnabled: boolean;
  readonly showToast: ShowToast;
  readonly t: TranslateFn;
  readonly setArchiveError: (msg: string | null) => void;
  readonly setArchiveConfirmOpen: (open: boolean) => void;
  readonly onClose: () => void;
  readonly onUpdated?: ((project: ProjectRecord) => void) | undefined;
}): Promise<void> {
  const { project, nextArchived, hapticsEnabled, showToast, t } = params;
  try {
    const res = await params.updateMutation.mutateAsync({
      projectId: project.id,
      baseVersion: project.version,
      patch: { archived: nextArchived },
    });
    await Promise.all([
      params.queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.projectsPrefix() }),
      params.queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.project(project.id) }),
    ]);
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    showToast({
      message: t(nextArchived ? "projects.archivedToast" : "projects.unarchivedToast"),
      tone: "success",
      haptic: "none",
    });
    params.setArchiveConfirmOpen(false);
    params.onClose();
    if (res.project) params.onUpdated?.(res.project);
  } catch (err) {
    const msg = formatErrorMessage(err, t, "mobile.projects.updateFailed");
    void triggerOutcomeHaptic(hapticsEnabled, "error");
    params.setArchiveError(msg);
    showToast({ message: msg, tone: "error" });
  }
}

async function executeDeleteProject(params: {
  readonly project: ProjectRecord;
  readonly allowHardDelete: boolean;
  readonly deleteProjectMutation: ReturnType<typeof useDeleteProjectMutation>;
  readonly syncCtx: ReturnType<typeof useOptionalSyncEngine>;
  readonly queryClient: QueryClient;
  readonly hapticsEnabled: boolean;
  readonly showToast: ShowToast;
  readonly t: TranslateFn;
  readonly setDeleteError: (msg: string | null) => void;
  readonly setDeleteConfirmOpen: (open: boolean) => void;
  readonly onClose: () => void;
  readonly onDeleted?: (() => void) | undefined;
}): Promise<void> {
  const { project, allowHardDelete, deleteProjectMutation, hapticsEnabled, showToast, t } = params;
  if (!allowHardDelete || deleteProjectMutation.isPending) return;
  params.setDeleteError(null);
  try {
    await deleteProjectMutation.mutateAsync(project.id);
    await cleanupDeletedProjectReplica({
      projectId: project.id,
      syncCtx: params.syncCtx,
      queryClient: params.queryClient,
    });
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    showToast({ message: t("projects.deletedToast"), tone: "success", haptic: "none" });
    params.setDeleteError(null);
    params.setDeleteConfirmOpen(false);
    params.onClose();
    params.onDeleted?.();
  } catch (err) {
    const msg = formatErrorMessage(err, t, "projects.deleteFailed");
    void triggerOutcomeHaptic(hapticsEnabled, "error");
    params.setDeleteError(msg);
    showToast({ message: msg, tone: "error" });
  }
}

function buildPersistLocalArgs(params: {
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
}): PersistLocalProjectArgs {
  return params;
}

export function useProjectFormSheetController({
  visible,
  mode,
  project,
  spaces,
  defaultSpaceId,
  onClose,
  onCreated,
  onUpdated,
  onDeleted,
}: UseProjectFormSheetControllerParams) {
  const { t } = useInkadeTranslation();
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

  const fields = useProjectFormFieldsState({ visible, mode, project, spaces, defaultSpaceId });
  const [localSaving, setLocalSaving] = useState(false);
  const busy =
    localSaving ||
    projectMutations.create.isPending ||
    projectMutations.update.isPending ||
    deleteProjectMutation.isPending;

  let desiredSheet: "form" | "archiveConfirm" | "deleteConfirm" | null = null;
  if (visible) {
    if (fields.deleteConfirmOpen && allowHardDelete) desiredSheet = "deleteConfirm";
    else if (fields.archiveConfirmOpen && mode === "edit" && Boolean(project)) desiredSheet = "archiveConfirm";
    else desiredSheet = "form";
  }
  const activeSheet = useSerialSheetTransition(desiredSheet);

  const handleSubmitCreate = async (trimmedName: string, nextTargetDate: string | null): Promise<void> => {
    const normalizedPrefix = fields.keyPrefix.trim().toUpperCase();
    if (!projectKeyPrefixSchema.safeParse(normalizedPrefix).success) {
      fields.setErrorText(t("projects.keyPrefixInvalid"));
      return;
    }
    let targetSpaceId = fields.spaceId ?? spaces[0]?.id;
    if (!targetSpaceId && isLocalOnly && localVaultSession) {
      const ensured = await ensureLocalVaultDefaultSpace(
        localVaultSession,
        t("mobile.localVault.defaultSpaceName"),
      );
      targetSpaceId = ensured.id;
    }
    if (!targetSpaceId) {
      fields.setErrorText(t("validation.required"));
      return;
    }
    if (!writeAccess.canWriteInSpace(targetSpaceId)) {
      const msg = writeAccess.sessionExpired
        ? t("mobile.offline.errorSessionExpired")
        : t("mobile.offline.errorPermissionDenied");
      fields.setErrorText(msg);
      showToast({ message: msg, tone: "error" });
      return;
    }
    fields.setErrorText(null);
    if (isLocalOnly) {
      await persistLocalProjectRecord({
        args: buildPersistLocalArgs({
          isCreate: true,
          id: createClientDeterministicId(ID_PREFIXES.project),
          spaceId: targetSpaceId,
          name: trimmedName,
          keyPrefix: fields.keyTouched ? normalizedPrefix : deriveProjectKeyPrefix(trimmedName),
          status: fields.status,
          color: fields.color,
          summary: fields.summary.trim(),
          targetDate: nextTargetDate,
          archivedAt: null,
        }),
        localVaultSession, hapticsEnabled, showToast, t,
        setLocalSaving, setErrorText: fields.setErrorText, onClose, onCreated, onUpdated,
      });
      return;
    }
    await runRemoteProjectCreate({
      spaceId: targetSpaceId, name: trimmedName, keyTouched: fields.keyTouched,
      keyPrefix: normalizedPrefix, status: fields.status, color: fields.color,
      summary: fields.summary.trim(), targetDate: nextTargetDate,
      createMutation: projectMutations.create, queryClient, hapticsEnabled, showToast, t, onClose, onCreated,
    });
  };

  const handleSubmit = async (): Promise<void> => {
    const trimmedName = fields.name.trim();
    if (!trimmedName) {
      fields.setErrorText(t("mobile.projects.nameRequired"));
      return;
    }
    const trimmedTargetDate = fields.targetDate.trim();
    if (trimmedTargetDate && !dailyDateSchema.safeParse(trimmedTargetDate).success) {
      fields.setTargetDateError(t("daily.invalidDateTitle", { date: trimmedTargetDate }));
      return;
    }
    fields.setTargetDateError(null);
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
      fields.setErrorText(msg);
      showToast({ message: msg, tone: "error" });
      return;
    }
    fields.setErrorText(null);
    if (isLocalOnly) {
      await persistLocalProjectRecord({
        args: buildPersistLocalArgs({
          isCreate: false,
          id: project.id,
          spaceId: project.spaceId,
          name: trimmedName,
          keyPrefix: project.keyPrefix,
          status: fields.status,
          color: fields.color,
          summary: fields.summary.trim(),
          targetDate: nextTargetDate,
          archivedAt: project.archivedAt,
          previous: project,
        }),
        localVaultSession, hapticsEnabled, showToast, t,
        setLocalSaving, setErrorText: fields.setErrorText, onClose, onCreated, onUpdated,
      });
      return;
    }
    await runRemoteProjectUpdate({
      project, name: trimmedName, status: fields.status, color: fields.color,
      summary: fields.summary.trim(), targetDate: nextTargetDate,
      updateMutation: projectMutations.update, queryClient, hapticsEnabled, showToast, t, onClose, onUpdated,
    });
  };

  const executeArchiveToggle = async (nextArchived: boolean): Promise<void> => {
    if (!project || !writeAccess.canWrite || busy) return;
    fields.setArchiveError(null);
    if (isLocalOnly) {
      await runLocalArchiveToggle({
        target: project, nextArchived, localVaultSession, hapticsEnabled, showToast, t,
        setLocalSaving, setArchiveError: fields.setArchiveError,
        setArchiveConfirmOpen: fields.setArchiveConfirmOpen, onClose, onUpdated,
      });
      return;
    }
    await runRemoteArchiveToggle({
      project, nextArchived, updateMutation: projectMutations.update, queryClient,
      hapticsEnabled, showToast, t, setArchiveError: fields.setArchiveError,
      setArchiveConfirmOpen: fields.setArchiveConfirmOpen, onClose, onUpdated,
    });
  };

  const handleConfirmDelete = async (): Promise<void> => {
    if (!project) return;
    await executeDeleteProject({
      project, allowHardDelete, deleteProjectMutation, syncCtx, queryClient,
      hapticsEnabled, showToast, t, setDeleteError: fields.setDeleteError,
      setDeleteConfirmOpen: fields.setDeleteConfirmOpen, onClose, onDeleted,
    });
  };

  const handlePressSubmit = (): void => {
    void handleSubmit().catch((err: unknown) => {
      const msg = formatErrorMessage(
        err,
        t,
        mode === "edit" ? "mobile.projects.updateFailed" : "mobile.projects.createFailed",
      );
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: msg, tone: "error" });
    });
  };

  return {
    ...fields,
    busy,
    activeSheet,
    allowHardDelete,
    canWrite: writeAccess.canWrite,
    archivePending: projectMutations.update.isPending,
    deletePending: deleteProjectMutation.isPending,
    executeArchiveToggle,
    handleConfirmDelete,
    handlePressSubmit,
  };
}

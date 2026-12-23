import {
  useDeleteProjectMutation,
  useOptionalSyncEngine,
  type WorkspaceDataAdapter,
} from "@inkade/client-runtime";
import {
  asSpaceId,
  canPerformHardDelete,
  dailyDateSchema,
  DOCUMENT_KINDS,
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
import { useMobileWorkspaceDataAdapter } from "../../providers/workspace-data-adapter-context.ts";
import { useIsLocalVaultMode } from "../../shell/local-only-capability-ui.ts";
import { useAppStore } from "../../store/app-store.ts";
import { deriveProjectKeyPrefix } from "./project-helpers.ts";
import { cleanupDeletedProjectReplica } from "./ProjectFormSheet.helpers.ts";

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

type ShowToast = ReturnType<typeof useAppStore.getState>["showToast"];
type TranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

async function ensureAdapterDefaultSpace(
  adapter: WorkspaceDataAdapter,
  defaultName: string,
): Promise<SpaceId> {
  const existing = await adapter.spaces.list({ includeArchived: false });
  const preferred =
    existing.find((sp) => sp.slug === "inbox") ??
    existing.find((sp) => sp.id === "spc_local_inbox") ??
    existing[0];
  if (preferred) return preferred.id;
  const created = await adapter.spaces.create({
    id: asSpaceId("spc_local_inbox"),
    slug: "inbox",
    name: defaultName,
    defaultKind: DOCUMENT_KINDS.byKey.Article,
    sortOrder: 0,
  });
  return created.id;
}

async function runProjectCreate(params: {
  readonly adapter: WorkspaceDataAdapter;
  readonly spaceId: SpaceId;
  readonly name: string;
  readonly keyTouched: boolean;
  readonly keyPrefix: string;
  readonly status: ProjectStatus;
  readonly color: string;
  readonly summary: string;
  readonly targetDate: string | null;
  readonly queryClient: QueryClient;
  readonly hapticsEnabled: boolean;
  readonly showToast: ShowToast;
  readonly t: TranslateFn;
  readonly setSaving: (saving: boolean) => void;
  readonly onClose: () => void;
  readonly onCreated?: ((project: ProjectRecord) => void) | undefined;
}): Promise<void> {
  const { adapter, hapticsEnabled, showToast, t } = params;
  params.setSaving(true);
  try {
    const resolvedKeyPrefix = params.keyTouched
      ? params.keyPrefix
      : deriveProjectKeyPrefix(params.name);
    const created = await adapter.projects.create({
      spaceId: params.spaceId,
      name: params.name,
      keyPrefix: resolvedKeyPrefix,
      status: params.status,
      color: params.color,
      summary: params.summary,
      targetDate: params.targetDate,
    });
    if (adapter.mode === "connected") {
      await Promise.all([
        params.queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.projectsPrefix() }),
        params.queryClient.invalidateQueries({
          queryKey: ["workspace-adapter-value", "connected"],
          predicate: (q) => {
            const key = q.queryKey[3];
            return typeof key === "string" && (key.startsWith("projects-list") || key.startsWith("tasks-projects") || key.startsWith("task-detail-projects") || key.startsWith("space-hub-projects"));
          },
        }),
      ]);
    }
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    showToast({ message: t("mobile.projects.createdToast"), tone: "success", haptic: "none" });
    params.onClose();
    params.onCreated?.(created);
  } catch (err) {
    const msg = formatErrorMessage(err, t, "mobile.projects.createFailed");
    void triggerOutcomeHaptic(hapticsEnabled, "error");
    showToast({ message: msg, tone: "error" });
  } finally {
    params.setSaving(false);
  }
}

async function runProjectUpdate(params: {
  readonly adapter: WorkspaceDataAdapter;
  readonly project: ProjectRecord;
  readonly name: string;
  readonly status: ProjectStatus;
  readonly color: string;
  readonly summary: string;
  readonly targetDate: string | null;
  readonly queryClient: QueryClient;
  readonly hapticsEnabled: boolean;
  readonly showToast: ShowToast;
  readonly t: TranslateFn;
  readonly setSaving: (saving: boolean) => void;
  readonly onClose: () => void;
  readonly onUpdated?: ((project: ProjectRecord) => void) | undefined;
}): Promise<void> {
  const { adapter, project, hapticsEnabled, showToast, t } = params;
  params.setSaving(true);
  try {
    const updated = await adapter.projects.update(project.id, {
      expectedVersion: project.version,
      name: params.name,
      status: params.status,
      color: params.color,
      summary: params.summary,
      targetDate: params.targetDate,
    });
    if (adapter.mode === "connected") {
      await Promise.all([
        params.queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.projectsPrefix() }),
        params.queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.project(project.id) }),
        params.queryClient.invalidateQueries({
          queryKey: ["workspace-adapter-value", "connected"],
          predicate: (q) => {
            const key = q.queryKey[3];
            return typeof key === "string" && (key.startsWith("project-detail:") || key.startsWith("projects-list") || key.startsWith("tasks-projects") || key.startsWith("task-detail-projects") || key.startsWith("space-hub-projects"));
          },
        }),
      ]);
    }
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    showToast({ message: t("mobile.projects.updatedToast"), tone: "success", haptic: "none" });
    params.onClose();
    if (updated) params.onUpdated?.(updated);
  } catch (err) {
    const msg = formatErrorMessage(err, t, "mobile.projects.updateFailed");
    void triggerOutcomeHaptic(hapticsEnabled, "error");
    showToast({ message: msg, tone: "error" });
  } finally {
    params.setSaving(false);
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

async function runArchiveToggle(params: {
  readonly adapter: WorkspaceDataAdapter;
  readonly project: ProjectRecord;
  readonly nextArchived: boolean;
  readonly queryClient: QueryClient;
  readonly hapticsEnabled: boolean;
  readonly showToast: ShowToast;
  readonly t: TranslateFn;
  readonly setArchivePending: (pending: boolean) => void;
  readonly setArchiveError: (msg: string | null) => void;
  readonly setArchiveConfirmOpen: (open: boolean) => void;
  readonly onClose: () => void;
  readonly onUpdated?: ((project: ProjectRecord) => void) | undefined;
}): Promise<void> {
  const { adapter, project, nextArchived, hapticsEnabled, showToast, t } = params;
  params.setArchivePending(true);
  try {
    const updated = await adapter.projects.update(project.id, {
      expectedVersion: project.version,
      archived: nextArchived,
    });
    if (adapter.mode === "connected") {
      await Promise.all([
        params.queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.projectsPrefix() }),
        params.queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.project(project.id) }),
        params.queryClient.invalidateQueries({
          queryKey: ["workspace-adapter-value", "connected"],
          predicate: (q) => {
            const key = q.queryKey[3];
            return typeof key === "string" && (key.startsWith("project-detail:") || key.startsWith("projects-list") || key.startsWith("tasks-projects") || key.startsWith("task-detail-projects") || key.startsWith("space-hub-projects"));
          },
        }),
      ]);
    }
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    showToast({
      message: t(nextArchived ? "projects.archivedToast" : "projects.unarchivedToast"),
      tone: "success",
      haptic: "none",
    });
    params.setArchiveConfirmOpen(false);
    params.onClose();
    if (updated) params.onUpdated?.(updated);
  } catch (err) {
    const msg = formatErrorMessage(err, t, "mobile.projects.updateFailed");
    void triggerOutcomeHaptic(hapticsEnabled, "error");
    params.setArchiveError(msg);
    showToast({ message: msg, tone: "error" });
  } finally {
    params.setArchivePending(false);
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
  const adapter = useMobileWorkspaceDataAdapter();
  const isLocalVaultMode = useIsLocalVaultMode();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const deleteProjectMutation = useDeleteProjectMutation();
  const writeAccess = useMobileWriteAccess({
    spaceId: mode === "edit" ? project?.spaceId : defaultSpaceId,
    entityType: "project",
  });
  const allowHardDelete =
    !isLocalVaultMode &&
    mode === "edit" &&
    Boolean(project) &&
    writeAccess.canHardDelete &&
    canPerformHardDelete(writeAccess.effectiveSummary, {
      isReadOnly: !writeAccess.isOnline || !writeAccess.isConnected || writeAccess.sessionExpired,
    });

  const fields = useProjectFormFieldsState({ visible, mode, project, spaces, defaultSpaceId });
  const [saving, setSaving] = useState(false);
  const [archivePending, setArchivePending] = useState(false);
  const busy = saving || archivePending || deleteProjectMutation.isPending;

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
    if (!adapter) {
      const msg = t("mobile.offline.errorPermissionDenied");
      fields.setErrorText(msg);
      showToast({ message: msg, tone: "error" });
      return;
    }
    let targetSpaceId = fields.spaceId ?? spaces[0]?.id;
    if (!targetSpaceId && adapter.mode === "local_only") {
      targetSpaceId = await ensureAdapterDefaultSpace(
        adapter,
        t("mobile.localVault.defaultSpaceName"),
      );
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
    await runProjectCreate({
      adapter, spaceId: targetSpaceId, name: trimmedName, keyTouched: fields.keyTouched,
      keyPrefix: normalizedPrefix, status: fields.status, color: fields.color,
      summary: fields.summary.trim(), targetDate: nextTargetDate,
      queryClient, hapticsEnabled, showToast, t, setSaving, onClose, onCreated,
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
    if (!adapter || !writeAccess.canWrite) {
      const msg = writeAccess.sessionExpired
        ? t("mobile.offline.errorSessionExpired")
        : t("mobile.offline.errorPermissionDenied");
      fields.setErrorText(msg);
      showToast({ message: msg, tone: "error" });
      return;
    }
    fields.setErrorText(null);
    await runProjectUpdate({
      adapter, project, name: trimmedName, status: fields.status, color: fields.color,
      summary: fields.summary.trim(), targetDate: nextTargetDate,
      queryClient, hapticsEnabled, showToast, t, setSaving, onClose, onUpdated,
    });
  };

  const executeArchiveToggle = async (nextArchived: boolean): Promise<void> => {
    if (!project || !adapter || !writeAccess.canWrite || busy) return;
    fields.setArchiveError(null);
    await runArchiveToggle({
      adapter, project, nextArchived, queryClient, hapticsEnabled, showToast, t,
      setArchivePending, setArchiveError: fields.setArchiveError,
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
    archivePending,
    deletePending: deleteProjectMutation.isPending,
    executeArchiveToggle,
    handleConfirmDelete,
    handlePressSubmit,
  };
}

import {
  asWorkspaceId,
  ignoreExpectedError,
  type ProjectRecord,
  type ProjectStatus,
  type SpaceId,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import type { useOptionalSyncEngine } from "@inkade/client-runtime";
import type { QueryClient } from "@tanstack/react-query";
import { getActiveMobileSyncStores } from "../../api/client.ts";
import { LOCAL_VAULT_WORKSPACE_PLACEHOLDER } from "../../shell/local-vault-normalizers.ts";
import { SPACE_COLOR_HEX } from "../../theme/tokens.ts";

export const PROJECT_FORM_COLOR_KEYS = Object.keys(SPACE_COLOR_HEX);

export type SpaceColorLabelKey =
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

export function resolveSpaceColorLabelKey(colorKey: string): SpaceColorLabelKey {
  return SPACE_COLOR_LABEL_KEYS[colorKey] ?? "mobile.projects.colorIndigo";
}

export function buildLocalProjectRecordSnapshot(params: {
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

export async function cleanupDeletedProjectReplica(params: {
  readonly projectId: ProjectRecord["id"];
  readonly syncCtx: ReturnType<typeof useOptionalSyncEngine>;
  readonly queryClient: QueryClient;
}): Promise<void> {
  const { projectId, syncCtx, queryClient } = params;
  const replicaCleanupErrors: string[] = [];
  const recordReplicaCleanupError = (step: string, err: unknown): void => {
    const message = err instanceof Error ? err.message : String(err);
    replicaCleanupErrors.push(`${step}: ${message}`);
    console.warn(`[mobile-projects] ${step} failed for ${projectId}`, err);
  };
  if (syncCtx?.replicaStore) {
    try {
      await syncCtx.replicaStore.deleteByRoot("project", projectId);
    } catch (err) {
      recordReplicaCleanupError("syncCtx.replicaStore.deleteByRoot", err);
    }
  }
  try {
    const stores = await getActiveMobileSyncStores();
    if (stores.replicaStore !== syncCtx?.replicaStore) {
      try {
        await stores.replicaStore.deleteByRoot("project", projectId);
      } catch (err) {
        recordReplicaCleanupError("activeStore.replicaStore.deleteByRoot", err);
      }
    }
  } catch (err) {
    recordReplicaCleanupError("getActiveMobileSyncStores", err);
  }
  queryClient.removeQueries({ queryKey: inkadeQueryKeys.project(projectId) });
  if (replicaCleanupErrors.length > 0) {
    await syncCtx?.outboxStore
      ?.appendDiagnostic({
        id: `diag_prj_del_${projectId}_${Date.now()}`,
        timestamp: new Date().toISOString(),
        level: "warn",
        phase: "storage",
        message: `Project ${projectId} deleted on server, but local replica cleanup failed; reconciling.`,
        detail: { projectId, errors: replicaCleanupErrors },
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
}

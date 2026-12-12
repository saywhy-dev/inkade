import {
  computeGuidanceContentHash,
  GUIDANCE_ERROR_CODES,
  InkadeError,
  projectKeyPrefixSchema,
  projectSlugSchema,
  validateGuidanceAttestation,
  type DocumentId,
  type ProjectRecord,
  type ProjectWithTaskStats,
  type Space,
} from "@inkade/core";
import type {
  DocumentRepo,
  EntityTagRepo,
  ProjectRepo,
  SpaceRepo,
  TransactionRunner,
} from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import { deriveDocumentTrustTier } from "../lib/trust.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import { loadAuthorizedActiveDocument, buildEntityScopePushdown } from "./scope-guard.ts";

export interface ProjectServiceDeps {
  readonly tx: TransactionRunner;
  readonly projectRepo: ProjectRepo;
  readonly spaceRepo: SpaceRepo;
  readonly documentRepo: DocumentRepo;
  readonly entityTagRepo: EntityTagRepo;
  readonly sseHub: SseHub;
  readonly auditService?: AuditService | undefined;
}

/**
 * Attaches authoritative, scope-pushed-down task counts to already-authorized projects.
 * A project with no visible tasks still receives an explicit zero count.
 */
export async function attachProjectTaskStats(
  deps: Pick<ProjectServiceDeps, "projectRepo">,
  principal: Principal,
  allSpaces: readonly Space[],
  projects: readonly ProjectRecord[],
): Promise<readonly ProjectWithTaskStats[]> {
  if (projects.length === 0) return [];
  const pushdown = buildEntityScopePushdown(principal, allSpaces, "task");
  const rows = pushdown.isEmpty
    ? []
    : await deps.projectRepo.listProjectTaskStats(principal.workspaceId, {
        projectIds: projects.map((project) => project.id),
        scope: pushdown.filter,
      });
  const statsByProjectId = new Map(rows.map((row) => [row.projectId, row]));
  return projects.map((project) => {
    const stats = statsByProjectId.get(project.id);
    return {
      ...project,
      taskStats: {
        totalTaskCount: stats?.totalTaskCount ?? 0,
        completedTaskCount: stats?.completedTaskCount ?? 0,
      },
    };
  });
}

function deriveSlugCandidate(name: string, suffix = ""): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  const root = base.length >= 2 && /^[a-z0-9]/.test(base) ? base : "project";
  const candidate = suffix ? `${root.slice(0, 70)}-${suffix}` : root;
  const parsed = projectSlugSchema.safeParse(candidate);
  return parsed.success ? parsed.data : `project-${Date.now().toString(36)}`;
}

function deriveKeyPrefixBase(name: string): string {
  const words = name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  let raw =
    words.length >= 2
      ? words
          .map((w) => w[0] ?? "")
          .join("")
          .slice(0, 5)
      : (words[0]?.slice(0, 4) ?? "");
  raw = raw.replace(/^[^A-Z]+/, "");
  if (raw.length < 2) raw = "PRJ";
  const parsed = projectKeyPrefixSchema.safeParse(raw);
  return parsed.success ? parsed.data : "PRJ";
}

export async function resolveUniqueProjectSlug(
  projectRepo: ProjectRepo,
  principal: Principal,
  name: string,
  requestedSlug?: string,
): Promise<string> {
  if (requestedSlug !== undefined) {
    const normalized = projectSlugSchema.parse(requestedSlug);
    const existing = await projectRepo.getProjectBySlug(principal.workspaceId, normalized);
    if (existing) {
      throw new InkadeError("CONFLICT", `Project slug "${normalized}" already exists`);
    }
    return normalized;
  }
  for (let i = 0; i < 20; i++) {
    const candidate = deriveSlugCandidate(name, i === 0 ? "" : String(i + 1));
    if (!(await projectRepo.getProjectBySlug(principal.workspaceId, candidate))) {
      return candidate;
    }
  }
  return deriveSlugCandidate(name, Date.now().toString(36));
}

export async function resolveUniqueProjectKeyPrefix(
  projectRepo: ProjectRepo,
  principal: Principal,
  name: string,
  requestedPrefix?: string,
): Promise<string> {
  if (requestedPrefix !== undefined) {
    const normalized = projectKeyPrefixSchema.parse(requestedPrefix);
    if (await projectRepo.getProjectByKeyPrefix(principal.workspaceId, normalized)) {
      throw new InkadeError("CONFLICT", `Project keyPrefix "${normalized}" already exists`);
    }
    return normalized;
  }
  const base = deriveKeyPrefixBase(name);
  for (let i = 0; i < 99; i++) {
    const suffix = i === 0 ? "" : String(i);
    const candidate = `${base.slice(0, Math.max(2, 8 - suffix.length))}${suffix}`;
    if (!(await projectRepo.getProjectByKeyPrefix(principal.workspaceId, candidate))) {
      return candidate;
    }
  }
  return `P${Date.now().toString(36).toUpperCase().slice(-5)}`;
}

export async function assertValidProjectGuidanceDoc(
  deps: Pick<ProjectServiceDeps, "documentRepo" | "spaceRepo">,
  principal: Principal,
  scopeId: string,
  guidanceDocId: DocumentId | null | undefined,
): Promise<void> {
  if (!guidanceDocId) return;
  const { doc } = await loadAuthorizedActiveDocument(
    { documentRepo: deps.documentRepo, spaceRepo: deps.spaceRepo },
    principal,
    guidanceDocId,
    "read",
  );
  const contentHash = computeGuidanceContentHash(doc.title, doc.contentMarkdown);
  const rejection = validateGuidanceAttestation({
    layerKind: "project",
    scopeId,
    docId: doc.id,
    title: doc.title,
    contentMarkdown: doc.contentMarkdown,
    contentHash,
    trustTier: doc.trustTier ?? deriveDocumentTrustTier(doc),
    ownerAttestedAt: doc.ownerAttestedAt ?? null,
    ownerAttestedHash: doc.ownerAttestedHash ?? null,
    trashedAt: doc.trashedAt,
    documentKind: doc.kind,
  });
  if (rejection) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Guidance document "${guidanceDocId}" must be an active, owner-authored, owner-attested article`,
      {
        code: GUIDANCE_ERROR_CODES.UNATTESTED,
        reason: rejection.reason,
        docId: guidanceDocId,
      },
    );
  }
}

export async function assertValidProjectDescriptionDoc(
  deps: Pick<ProjectServiceDeps, "documentRepo" | "spaceRepo">,
  principal: Principal,
  descriptionDocId: DocumentId | null | undefined,
): Promise<void> {
  if (!descriptionDocId) return;
  await loadAuthorizedActiveDocument(
    { documentRepo: deps.documentRepo, spaceRepo: deps.spaceRepo },
    principal,
    descriptionDocId,
    "read",
  );
}

export function publishProjectEvent(
  sseHub: SseHub,
  principal: Principal,
  action: "created" | "updated" | "archived" | "deleted",
  project: Pick<ProjectRecord, "id" | "spaceId">,
  ctx?: ExecutionContext,
): void {
  if (ctx?.suppressSse) return;
  sseHub.publish({
    type: "entity.changed",
    workspaceId: principal.workspaceId,
    spaceId: project.spaceId,
    entityType: "project",
    entityId: project.id,
    actorType: principal.actorType,
    payload: {
      entity: "project",
      action,
      entityId: project.id,
      projectId: project.id,
      target: { entityType: "project", entityId: project.id },
    },
  });
}

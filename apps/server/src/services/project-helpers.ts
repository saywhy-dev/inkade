import {
  computeGuidanceContentHash,
  createEntityChangedPayload,
  GUIDANCE_ERROR_CODES,
  InkadeError,
  projectKeyPrefixSchema,
  projectSlugSchema,
  PROJECT_SLUG_MAX_LENGTH,
  validateGuidanceAttestation,
  type DocumentId,
  type ProjectRecord,
  type ProjectWithTaskStats,
  type Space,
  CORE_ENTITY_TYPES,
  WORKFLOW_SCOPE_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import { deriveDocumentTrustTier } from "../lib/trust.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import { loadAuthorizedActiveDocument, buildEntityScopePushdown } from "./scope-guard.ts";

export interface ProjectServiceDeps {
  readonly kernel: InkadeDbKernel;
  readonly sseHub: SseHub;
  readonly auditService?: AuditService | undefined;
}

/**
 * Attaches authoritative, scope-pushed-down task counts to already-authorized projects.
 * A project with no visible tasks still receives an explicit zero count.
 */
export async function attachProjectTaskStats(
  kernel: Pick<InkadeDbKernel, "work">,
  principal: Principal,
  allSpaces: readonly Space[],
  projects: readonly ProjectRecord[],
): Promise<readonly ProjectWithTaskStats[]> {
  if (projects.length === 0) return [];
  const pushdown = buildEntityScopePushdown(principal, allSpaces, "task");
  const rows = pushdown.isEmpty
    ? []
    : await kernel.work.listProjectTaskStats(principal.workspaceId, {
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
  kernel: Pick<InkadeDbKernel, "work">,
  principal: Principal,
  name: string,
  requestedSlug?: string,
): Promise<string> {
  if (requestedSlug !== undefined) {
    const normalized = projectSlugSchema.parse(requestedSlug);
    const existing = await kernel.work.getProjectBySlug(principal.workspaceId, normalized);
    if (existing) {
      throw new InkadeError("CONFLICT", `Project slug "${normalized}" already exists`);
    }
    return normalized;
  }
  for (let i = 0; i < 20; i++) {
    const candidate = deriveSlugCandidate(name, i === 0 ? "" : String(i + 1));
    if (!(await kernel.work.getProjectBySlug(principal.workspaceId, candidate))) {
      return candidate;
    }
  }
  return deriveSlugCandidate(name, Date.now().toString(36));
}

/** Rename-policy allocator: appends `-2`..`-100` while respecting the 120-char slug ceiling. */
export async function resolveUniqueImportProjectSlug(
  kernel: Pick<InkadeDbKernel, "work">,
  principal: Principal,
  requestedSlug: string | undefined,
  name: string,
  takenSlugs: ReadonlySet<string> = new Set(),
): Promise<string> {
  const isTaken = async (candidate: string): Promise<boolean> =>
    takenSlugs.has(candidate) ||
    Boolean(await kernel.work.getProjectBySlug(principal.workspaceId, candidate));
  if (requestedSlug === undefined) {
    const base = deriveSlugCandidate(name);
    if (!(await isTaken(base))) return base;
    for (let i = 1; i < 100; i += 1) {
      const candidate = deriveSlugCandidate(name, String(i + 1));
      if (!(await isTaken(candidate))) return candidate;
    }
    return deriveSlugCandidate(name, `${Date.now().toString(36)}`);
  }
  const base = projectSlugSchema.parse(requestedSlug);
  if (!(await isTaken(base))) return base;
  for (let i = 2; i <= 100; i += 1) {
    const suffix = `-${i}`;
    const stem = base
      .slice(0, Math.max(1, PROJECT_SLUG_MAX_LENGTH - suffix.length))
      .replace(/-+$/g, "");
    const parsed = projectSlugSchema.safeParse(`${stem}${suffix}`);
    if (parsed.success && !(await isTaken(parsed.data))) return parsed.data;
  }
  return deriveSlugCandidate(`${name}-${Date.now().toString(36)}`);
}

/** Rename-policy allocator for import project key prefixes (2-8 uppercase alphanumerics). */
export async function resolveUniqueImportProjectKeyPrefix(
  kernel: Pick<InkadeDbKernel, "work">,
  principal: Principal,
  name: string,
  requestedPrefix: string | undefined,
  takenPrefixes: ReadonlySet<string> = new Set(),
): Promise<string> {
  const base = deriveKeyPrefixBase(name);
  const requested = requestedPrefix === undefined ? undefined : projectKeyPrefixSchema.parse(requestedPrefix);
  const isTaken = async (candidate: string): Promise<boolean> =>
    takenPrefixes.has(candidate) ||
    Boolean(await kernel.work.getProjectByKeyPrefix(principal.workspaceId, candidate));
  const explicit = requested !== undefined && requested !== base ? requested : undefined;
  if (explicit !== undefined) {
    if (!(await isTaken(explicit))) return explicit;
    for (let i = 2; i <= 100; i += 1) {
      const suffix = String(i);
      const stem = explicit.slice(0, Math.max(2, 8 - suffix.length));
      const candidate = `${stem}${suffix}`;
      if (!(await isTaken(candidate))) return candidate;
    }
  }
  for (let i = 0; i < 99; i += 1) {
    const suffix = i === 0 ? "" : String(i);
    const candidate = `${base.slice(0, Math.max(2, 8 - suffix.length))}${suffix}`;
    if (!(await isTaken(candidate))) return candidate;
  }
  return `P${Date.now().toString(36).toUpperCase().slice(-5)}`;
}

export async function resolveUniqueProjectKeyPrefix(
  kernel: Pick<InkadeDbKernel, "work">,
  principal: Principal,
  name: string,
  requestedPrefix?: string,
): Promise<string> {
  const base = deriveKeyPrefixBase(name);
  const normalizedRequest = requestedPrefix === undefined ? undefined : projectKeyPrefixSchema.parse(requestedPrefix);
  // The untouched form may still send the auto-derived placeholder (e.g. "PRJ" for CJK names).
  // Treat that as an automatic prefix so consecutive projects get unique suffixes instead of a conflict.
  const isExplicitPrefix = normalizedRequest !== undefined && normalizedRequest !== base;
  if (normalizedRequest !== undefined && isExplicitPrefix) {
    if (await kernel.work.getProjectByKeyPrefix(principal.workspaceId, normalizedRequest)) {
      throw new InkadeError("CONFLICT", `Project keyPrefix "${normalizedRequest}" already exists`);
    }
    return normalizedRequest;
  }
  for (let i = 0; i < 99; i++) {
    const suffix = i === 0 ? "" : String(i);
    const candidate = `${base.slice(0, Math.max(2, 8 - suffix.length))}${suffix}`;
    if (!(await kernel.work.getProjectByKeyPrefix(principal.workspaceId, candidate))) {
      return candidate;
    }
  }
  return `P${Date.now().toString(36).toUpperCase().slice(-5)}`;
}

export async function assertValidProjectGuidanceDoc(
  kernel: InkadeDbKernel,
  principal: Principal,
  scopeId: string,
  guidanceDocId: DocumentId | null | undefined,
): Promise<void> {
  if (!guidanceDocId) return;
  const { doc } = await loadAuthorizedActiveDocument(
    kernel,
    principal,
    guidanceDocId,
    "read",
  );
  const contentHash = computeGuidanceContentHash(doc.title, doc.contentMarkdown);
  const rejection = validateGuidanceAttestation({
    layerKind: WORKFLOW_SCOPE_TYPES.byKey.Project,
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
  kernel: InkadeDbKernel,
  principal: Principal,
  descriptionDocId: DocumentId | null | undefined,
): Promise<void> {
  if (!descriptionDocId) return;
  await loadAuthorizedActiveDocument(
    kernel,
    principal,
    descriptionDocId,
    "read",
  );
}

/**
 * Publishes one project entity-change frame.
 *
 * Inside a `CommandPipeline` (`ctx.postCommit` present) the frame is queued and only fires after
 * the outermost transaction commits, so a rolled-back project write emits zero SSE frames.
 * Direct service calls outside the pipeline keep the original synchronous behaviour.
 */
export function publishProjectEvent(
  sseHub: SseHub,
  principal: Principal,
  action: "created" | "updated" | "archived" | "deleted",
  project: Pick<ProjectRecord, "id" | "spaceId">,
  ctx?: ExecutionContext,
): void {
  if (ctx?.suppressSse) return;
  const publish = (): void => {
    sseHub.publish({
      type: "entity.changed",
      workspaceId: principal.workspaceId,
      spaceId: project.spaceId,
      entityType: CORE_ENTITY_TYPES.byKey.Project,
      entityId: project.id,
      actorType: principal.actorType,
      payload: createEntityChangedPayload({
        entity: "project",
        action,
        entityId: project.id,
        projectId: project.id,
        target: { entityType: CORE_ENTITY_TYPES.byKey.Project, entityId: project.id },
      }),
    });
  };
  const postCommit = ctx?.postCommit;
  if (postCommit !== undefined) {
    postCommit.enqueueSse(publish);
    return;
  }
  publish();
}

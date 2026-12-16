import { and, asc, desc, eq } from "drizzle-orm";
import {
  createId,
  ID_PREFIXES,
  InkadeError,
  WORKSPACE_ROLE_RANK,
  type UserId,
  type UserSessionSummary,
  type WorkspaceInvitation,
  type WorkspaceInvitationId,
} from "@inkade/core";
import { sessions } from "../../../../schema/auth-sqlite.ts";
import { workspaceInvitations, workspaceMembers } from "../../../../schema/sqlite.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/common.ts";
import { mapWorkspaceInvitationRow } from "../../mappers/index.ts";
import type { CreateWorkspaceInvitationRepoInput } from "../workspace-auth.store.ts";

function toCanonicalIso(value: string): string {
  const trimmed = value.trim();
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : trimmed;
}

export function createWorkspaceInvitationOp(
  ctx: SqliteRepoContext,
  input: CreateWorkspaceInvitationRepoInput,
): Promise<WorkspaceInvitation> {
  return ctx.tx.runAtomic(() => {
    const ts = nowIso();
    const row: typeof workspaceInvitations.$inferSelect = {
      id: input.id ?? createId(ID_PREFIXES.workspaceInvitation),
      workspaceId: input.workspaceId,
      email: input.email.trim(),
      role: input.role,
      tokenHash: input.tokenHash,
      tokenPrefix: input.tokenPrefix,
      invitedByUserId: input.invitedByUserId,
      expiresAt: toCanonicalIso(input.expiresAt),
      acceptedAt: null,
      acceptedByUserId: null,
      revokedAt: null,
      createdAt: ts,
    };
    ctx.db.insert(workspaceInvitations).values(row).run();
    return mapWorkspaceInvitationRow(row);
  });
}

export function listWorkspaceInvitationsOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
): Promise<readonly WorkspaceInvitation[]> {
  return syncToPromise(() => {
    const rows = ctx.db
      .select()
      .from(workspaceInvitations)
      .where(eq(workspaceInvitations.workspaceId, workspaceId))
      .orderBy(desc(workspaceInvitations.createdAt), asc(workspaceInvitations.id))
      .all();
    return rows.map(mapWorkspaceInvitationRow);
  });
}

export function findWorkspaceInvitationByHashOp(
  ctx: SqliteRepoContext,
  tokenHash: string,
): Promise<WorkspaceInvitation | null> {
  return syncToPromise(() => {
    const row = ctx.db
      .select()
      .from(workspaceInvitations)
      .where(eq(workspaceInvitations.tokenHash, tokenHash))
      .get();
    return row ? mapWorkspaceInvitationRow(row) : null;
  });
}

/**
 * Atomically consumes a pending, non-revoked, non-expired invitation inside a write transaction
 * (preventing replay and concurrent double-acceptance) and grants workspace membership without
 * demoting an existing higher-privilege member.
 */
export function acceptWorkspaceInvitationOp(
  ctx: SqliteRepoContext,
  id: WorkspaceInvitationId | string,
  userId: UserId | string,
  nowIsoOverride?: string,
): Promise<WorkspaceInvitation | null> {
  return ctx.tx.runAtomic(() => {
    const ts = toCanonicalIso(nowIsoOverride ?? nowIso());
    const result = ctx.sqlite
      .query(
        `UPDATE workspace_invitations
         SET accepted_at = ?, accepted_by_user_id = ?
         WHERE id = ?
           AND accepted_at IS NULL
           AND revoked_at IS NULL
           AND expires_at > ?`,
      )
      .run(ts, userId, id, ts);

    if (result.changes !== 1) {
      return null;
    }

    const updated = ctx.db
      .select()
      .from(workspaceInvitations)
      .where(eq(workspaceInvitations.id, id))
      .get();
    if (!updated) {
      return null;
    }

    const existingMember = ctx.db
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, updated.workspaceId),
          eq(workspaceMembers.userId, userId),
        ),
      )
      .get();

    if (!existingMember) {
      ctx.db
        .insert(workspaceMembers)
        .values({
          workspaceId: updated.workspaceId,
          userId,
          role: updated.role,
          joinedAt: ts,
          updatedAt: ts,
        })
        .run();
    } else if (
      WORKSPACE_ROLE_RANK[updated.role] > WORKSPACE_ROLE_RANK[existingMember.role]
    ) {
      ctx.db
        .update(workspaceMembers)
        .set({ role: updated.role, updatedAt: ts })
        .where(
          and(
            eq(workspaceMembers.workspaceId, updated.workspaceId),
            eq(workspaceMembers.userId, userId),
          ),
        )
        .run();
    }

    return mapWorkspaceInvitationRow(updated);
  });
}

export function revokeWorkspaceInvitationOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
  id: WorkspaceInvitationId | string,
  nowIsoOverride?: string,
): Promise<WorkspaceInvitation> {
  return ctx.tx.runAtomic(() => {
    const existing = ctx.db
      .select()
      .from(workspaceInvitations)
      .where(
        and(eq(workspaceInvitations.workspaceId, workspaceId), eq(workspaceInvitations.id, id)),
      )
      .get();
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Workspace invitation "${id}" not found`);
    }
    if (existing.acceptedAt !== null) {
      throw new InkadeError("CONFLICT", `Workspace invitation "${id}" has already been accepted`);
    }
    if (existing.revokedAt !== null) {
      return mapWorkspaceInvitationRow(existing);
    }

    const ts = toCanonicalIso(nowIsoOverride ?? nowIso());
    ctx.db
      .update(workspaceInvitations)
      .set({ revokedAt: ts })
      .where(eq(workspaceInvitations.id, id))
      .run();
    return mapWorkspaceInvitationRow({ ...existing, revokedAt: ts });
  });
}

export function listUserSessionsOp(
  ctx: SqliteRepoContext,
  userId: UserId | string,
  currentSessionId?: string | null,
): Promise<readonly UserSessionSummary[]> {
  return syncToPromise(() => {
    const rows = ctx.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, userId))
      .orderBy(desc(sessions.updatedAt), desc(sessions.createdAt), asc(sessions.id))
      .all();

    return rows.map((row) => ({
      id: row.id,
      ipAddress: row.ipAddress ?? null,
      userAgent: row.userAgent ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      isCurrent:
        currentSessionId !== null && currentSessionId !== undefined && row.id === currentSessionId,
    }));
  });
}

export function revokeUserSessionOp(
  ctx: SqliteRepoContext,
  userId: UserId | string,
  sessionId: string,
): Promise<boolean> {
  return ctx.tx.runAtomic(() => {
    const res = ctx.sqlite
      .query("DELETE FROM sessions WHERE user_id = ? AND id = ?")
      .run(userId, sessionId);
    return res.changes > 0;
  });
}

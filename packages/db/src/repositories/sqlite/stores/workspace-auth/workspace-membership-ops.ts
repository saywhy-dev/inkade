import { and, eq } from "drizzle-orm";
import {
  asUserId,
  asWorkspaceId,
  createId,
  ID_PREFIXES,
  InkadeError,
  type UserId,
  type Workspace,
  type WorkspaceMember,
  type WorkspaceMembershipSummary,
  type WorkspaceRole,
  CORE_ENTITY_TYPES,
  SYNC_CHANGELOG_OPS,
} from "@inkade/core";
import { DEFAULT_LOCAL_OWNER_ID } from "@inkade/core";
import { workspaceMembers, workspaces } from "../../../../schema/sqlite.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/common.ts";
import { deleteSearchIndexByWorkspaceSync } from "../../helpers/fts.ts";
import { mapWorkspaceRow } from "../../mappers/index.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";
import { seedBuiltInObjectTypesSync } from "../../helpers/object-types-seed.ts";
import type { CreateWorkspaceRecordInput, UpdateWorkspaceInput } from "../workspace-auth.store.ts";

interface WorkspaceMemberJoinedRow {
  readonly workspace_id: string;
  readonly user_id: string;
  readonly email: string;
  readonly name: string;
  readonly role: WorkspaceRole;
  readonly joined_at: string;
  readonly updated_at: string;
}

interface WorkspaceMembershipSummaryRow {
  readonly workspace_id: string;
  readonly slug: string;
  readonly name: string;
  readonly role: WorkspaceRole;
  readonly owner_user_id: string;
  readonly member_count: number;
  readonly created_at: string;
}

const MEMBER_SELECT_SQL = `SELECT m.workspace_id, m.user_id, COALESCE(u.email, '') AS email,
  COALESCE(u.name, '') AS name, m.role, m.joined_at, m.updated_at
  FROM workspace_members m LEFT JOIN users u ON u.id = m.user_id`;

function mapMemberJoinedRow(row: WorkspaceMemberJoinedRow): WorkspaceMember {
  return {
    workspaceId: asWorkspaceId(row.workspace_id),
    userId: asUserId(row.user_id),
    email: row.email,
    name: row.name,
    role: row.role,
    joinedAt: row.joined_at,
    updatedAt: row.updated_at,
  };
}

function selectWorkspaceMemberSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  userId: string,
): WorkspaceMember | null {
  const row = ctx.sqlite
    .query<WorkspaceMemberJoinedRow, [string, string]>(
      `${MEMBER_SELECT_SQL} WHERE m.workspace_id = ? AND m.user_id = ?`,
    )
    .get(workspaceId, userId);
  return row ? mapMemberJoinedRow(row) : null;
}

function ensureOwnerMembershipSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  ownerUserId: string,
  ts: string,
): void {
  if (!ownerUserId.trim()) return;
  ctx.sqlite
    .query(
      `INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role, joined_at, updated_at)
       VALUES (?, ?, 'owner', ?, ?)`,
    )
    .run(workspaceId, ownerUserId, ts, ts);
}

export function ensureWorkspaceOp(
  ctx: SqliteRepoContext,
  input: CreateWorkspaceRecordInput,
): Promise<Workspace> {
  return ctx.tx.runAtomic(() => {
    const existing = ctx.db.select().from(workspaces).where(eq(workspaces.slug, input.slug)).get();
    if (existing) {
      ensureOwnerMembershipSync(ctx, existing.id, existing.ownerUserId, existing.createdAt);
      return mapWorkspaceRow(existing);
    }

    const ts = nowIso();
    const row = {
      id: input.id ?? createId(ID_PREFIXES.workspace),
      slug: input.slug,
      name: input.name,
      ownerUserId: input.ownerUserId,
      createdAt: ts,
      updatedAt: ts,
    };
    ctx.db.insert(workspaces).values(row).run();
    seedBuiltInObjectTypesSync(ctx.db, row.id, ts);
    ensureOwnerMembershipSync(ctx, row.id, row.ownerUserId, ts);
    recordSyncChangeSync(ctx.sqlite, row.id, [
      { entityType: CORE_ENTITY_TYPES.byKey.Workspace, entityId: row.id, op: SYNC_CHANGELOG_OPS.byKey.Put, scopeRootType: CORE_ENTITY_TYPES.byKey.Workspace, scopeRootId: row.id, occurredAt: ts },
    ]);
    return mapWorkspaceRow(row);
  });
}

export function createWorkspaceOp(
  ctx: SqliteRepoContext,
  input: CreateWorkspaceRecordInput,
): Promise<Workspace> {
  return ctx.tx.runAtomic(() => {
    const conflict = ctx.db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.slug, input.slug))
      .get();
    if (conflict) {
      throw new InkadeError("CONFLICT", `Workspace slug "${input.slug}" already exists`);
    }

    const ts = nowIso();
    const row = {
      id: input.id ?? createId(ID_PREFIXES.workspace),
      slug: input.slug,
      name: input.name.trim(),
      ownerUserId: input.ownerUserId,
      createdAt: ts,
      updatedAt: ts,
    };
    ctx.db.insert(workspaces).values(row).run();
    seedBuiltInObjectTypesSync(ctx.db, row.id, ts);
    ensureOwnerMembershipSync(ctx, row.id, row.ownerUserId, ts);
    recordSyncChangeSync(ctx.sqlite, row.id, [
      { entityType: CORE_ENTITY_TYPES.byKey.Workspace, entityId: row.id, op: SYNC_CHANGELOG_OPS.byKey.Put, scopeRootType: CORE_ENTITY_TYPES.byKey.Workspace, scopeRootId: row.id, occurredAt: ts },
    ]);
    return mapWorkspaceRow(row);
  });
}

export function updateWorkspaceOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
  input: UpdateWorkspaceInput,
): Promise<Workspace> {
  return ctx.tx.runAtomic(() => {
    const current = ctx.db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
    if (!current) {
      throw new InkadeError("NOT_FOUND", `Workspace "${workspaceId}" not found`);
    }
    const ts = nowIso();
    const nextName = input.name.trim();
    ctx.db
      .update(workspaces)
      .set({ name: nextName, updatedAt: ts })
      .where(eq(workspaces.id, workspaceId))
      .run();
    recordSyncChangeSync(ctx.sqlite, workspaceId, [
      { entityType: CORE_ENTITY_TYPES.byKey.Workspace, entityId: workspaceId, op: SYNC_CHANGELOG_OPS.byKey.Put, scopeRootType: CORE_ENTITY_TYPES.byKey.Workspace, scopeRootId: workspaceId, occurredAt: ts },
    ]);
    return mapWorkspaceRow({ ...current, name: nextName, updatedAt: ts });
  });
}

export function deleteWorkspaceOp(ctx: SqliteRepoContext, workspaceId: string): Promise<void> {
  return ctx.tx.runAtomic(() => {
    const existing = ctx.db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .get();
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Workspace "${workspaceId}" not found`);
    }
    deleteSearchIndexByWorkspaceSync(ctx.sqlite, workspaceId);
    // Break self-references before deleting in strict reverse dependency order.
    ctx.sqlite.query("UPDATE spaces SET parent_id = NULL WHERE workspace_id = ?").run(workspaceId);
    ctx.sqlite.query("UPDATE tasks SET parent_task_id = NULL, delegated_binding_id = NULL WHERE workspace_id = ?").run(workspaceId);
    ctx.sqlite.query("DELETE FROM tasks WHERE workspace_id = ?").run(workspaceId);
    ctx.sqlite.query("DELETE FROM projects WHERE workspace_id = ?").run(workspaceId);
    ctx.sqlite.query("DELETE FROM objects WHERE workspace_id = ?").run(workspaceId);
    ctx.sqlite.query("DELETE FROM object_types WHERE workspace_id = ?").run(workspaceId);
    ctx.db.delete(workspaces).where(eq(workspaces.id, workspaceId)).run();
  });
}

export function claimWorkspaceOwnerIfUnsetOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
  ownerUserId: UserId | string,
): Promise<Workspace> {
  return ctx.tx.runAtomic(() => {
    const current = ctx.db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
    if (!current) {
      throw new InkadeError("NOT_FOUND", `Workspace "${workspaceId}" not found`);
    }
    if (current.ownerUserId === DEFAULT_LOCAL_OWNER_ID || current.ownerUserId === "") {
      const ts = nowIso();
      ctx.db
        .update(workspaces)
        .set({ ownerUserId, updatedAt: ts })
        .where(eq(workspaces.id, workspaceId))
        .run();
      ctx.db
        .delete(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.userId, DEFAULT_LOCAL_OWNER_ID),
          ),
        )
        .run();
      ctx.sqlite
        .query(
          `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at, updated_at)
           VALUES (?, ?, 'owner', ?, ?)
           ON CONFLICT(workspace_id, user_id)
           DO UPDATE SET role = 'owner', updated_at = excluded.updated_at`,
        )
        .run(workspaceId, ownerUserId, ts, ts);
      recordSyncChangeSync(ctx.sqlite, workspaceId, [
        { entityType: CORE_ENTITY_TYPES.byKey.Workspace, entityId: workspaceId, op: SYNC_CHANGELOG_OPS.byKey.Put, scopeRootType: CORE_ENTITY_TYPES.byKey.Workspace, scopeRootId: workspaceId, occurredAt: ts },
      ]);
      return mapWorkspaceRow({ ...current, ownerUserId, updatedAt: ts });
    }
    return mapWorkspaceRow(current);
  });
}

export function listWorkspacesForUserOp(
  ctx: SqliteRepoContext,
  userId: UserId | string,
): Promise<readonly WorkspaceMembershipSummary[]> {
  return syncToPromise(() => {
    const rows = ctx.sqlite
      .query<WorkspaceMembershipSummaryRow, [string]>(
        `SELECT w.id AS workspace_id, w.slug AS slug, w.name AS name, m.role AS role,
                w.owner_user_id AS owner_user_id, w.created_at AS created_at,
                (SELECT COUNT(*) FROM workspace_members m2 WHERE m2.workspace_id = w.id) AS member_count
         FROM workspace_members m
         INNER JOIN workspaces w ON w.id = m.workspace_id
         WHERE m.user_id = ?
         ORDER BY CASE WHEN m.role = 'owner' THEN 0 ELSE 1 END ASC, m.joined_at ASC, w.id ASC`,
      )
      .all(userId);
    return rows.map((row) => ({
      workspaceId: asWorkspaceId(row.workspace_id),
      slug: row.slug,
      name: row.name,
      role: row.role,
      ownerUserId: asUserId(row.owner_user_id),
      memberCount: Number(row.member_count),
      createdAt: row.created_at,
    }));
  });
}

export function getWorkspaceMembershipOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
  userId: UserId | string,
): Promise<WorkspaceMember | null> {
  return syncToPromise(() => selectWorkspaceMemberSync(ctx, workspaceId, userId));
}

export function upsertWorkspaceMemberOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
  userId: UserId | string,
  role: WorkspaceRole,
): Promise<WorkspaceMember> {
  return ctx.tx.runAtomic(() => {
    const ws = ctx.db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .get();
    if (!ws) {
      throw new InkadeError("NOT_FOUND", `Workspace "${workspaceId}" not found`);
    }
    const ts = nowIso();
    ctx.sqlite
      .query(
        `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(workspace_id, user_id)
         DO UPDATE SET role = excluded.role, updated_at = excluded.updated_at`,
      )
      .run(workspaceId, userId, role, ts, ts);
    const member = selectWorkspaceMemberSync(ctx, workspaceId, userId);
    if (!member) {
      throw new InkadeError("INTERNAL_ERROR", "Failed to read upserted workspace member");
    }
    return member;
  });
}

export function listWorkspaceMembersOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
): Promise<readonly WorkspaceMember[]> {
  return syncToPromise(() => {
    const rows = ctx.sqlite
      .query<WorkspaceMemberJoinedRow, [string]>(
        `${MEMBER_SELECT_SQL}
         WHERE m.workspace_id = ?
         ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'editor' THEN 2 ELSE 3 END ASC,
                  m.joined_at ASC, m.user_id ASC`,
      )
      .all(workspaceId);
    return rows.map(mapMemberJoinedRow);
  });
}

export function updateWorkspaceMemberRoleOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
  userId: UserId | string,
  role: WorkspaceRole,
): Promise<WorkspaceMember> {
  return ctx.tx.runAtomic(() => {
    const result = ctx.sqlite
      .query(
        `UPDATE workspace_members SET role = ?, updated_at = ?
         WHERE workspace_id = ? AND user_id = ?`,
      )
      .run(role, nowIso(), workspaceId, userId);
    if (result.changes === 0) {
      throw new InkadeError("NOT_FOUND", `Workspace member "${userId}" not found`);
    }
    const member = selectWorkspaceMemberSync(ctx, workspaceId, userId);
    if (!member) {
      throw new InkadeError("INTERNAL_ERROR", "Failed to read updated workspace member");
    }
    return member;
  });
}

export function removeWorkspaceMemberOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
  userId: UserId | string,
): Promise<void> {
  return ctx.tx.runAtomic(() => {
    const result = ctx.sqlite
      .query("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
      .run(workspaceId, userId);
    if (result.changes === 0) {
      throw new InkadeError("NOT_FOUND", `Workspace member "${userId}" not found`);
    }
  });
}

export function countWorkspaceOwnersOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
): Promise<number> {
  return syncToPromise(() => {
    const row = ctx.sqlite
      .query<{ count: number }, [string]>(
        "SELECT COUNT(*) AS count FROM workspace_members WHERE workspace_id = ? AND role = 'owner'",
      )
      .get(workspaceId);
    return Number(row?.count ?? 0);
  });
}

export function countRealWorkspaceMembersOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
): Promise<number> {
  return syncToPromise(() => {
    const row = ctx.sqlite
      .query<{ count: number }, [string, string]>(
        `SELECT COUNT(*) AS count FROM workspace_members
         WHERE workspace_id = ? AND user_id != ? AND user_id != ''`,
      )
      .get(workspaceId, DEFAULT_LOCAL_OWNER_ID);
    return Number(row?.count ?? 0);
  });
}

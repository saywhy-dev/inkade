import { eq, sql } from "drizzle-orm";
import type {
  CreateDocumentTemplateInput,
  DocumentKind,
  DocumentTemplate,
  TemplateId,
  UpdateDocumentTemplateInput,
  UserId,
  UserSessionSummary,
  Workspace,
  WorkspaceId,
  WorkspaceInvitation,
  WorkspaceInvitationId,
  WorkspaceMember,
  WorkspaceMembershipSummary,
  WorkspaceRole,
} from "@inkade/core";
import { users } from "../../../../schema/auth-sqlite.ts";
import { workspaces } from "../../../../schema/sqlite.ts";
import { syncToPromise, type SqliteRepoContext } from "../../helpers/index.ts";
import { mapWorkspaceRow } from "../../mappers/workspace.ts";
import {
  acceptWorkspaceInvitationOp,
  createWorkspaceInvitationOp,
  findWorkspaceInvitationByHashOp,
  listUserSessionsOp,
  listWorkspaceInvitationsOp,
  revokeUserSessionOp,
  revokeWorkspaceInvitationOp,
} from "./workspace-invitations-sessions-ops.ts";
import {
  claimWorkspaceOwnerIfUnsetOp,
  countRealWorkspaceMembersOp,
  countWorkspaceOwnersOp,
  createWorkspaceOp,
  deleteWorkspaceOp,
  ensureWorkspaceOp,
  getWorkspaceMembershipOp,
  listWorkspaceMembersOp,
  listWorkspacesForUserOp,
  removeWorkspaceMemberOp,
  updateWorkspaceMemberRoleOp,
  updateWorkspaceOp,
  upsertWorkspaceMemberOp,
} from "./workspace-membership-ops.ts";
import {
  createDocumentTemplateOp,
  deleteDocumentTemplateOp,
  getDefaultDailyTemplateOp,
  getDocumentTemplateByIdOp,
  listDocumentTemplatesOp,
  updateDocumentTemplateOp,
} from "./workspace-templates-ops.ts";
import type { CreateWorkspaceInvitationRepoInput, CreateWorkspaceRecordInput, UpdateWorkspaceInput } from "../workspace-auth.store.ts";

export function createWorkspaceOps(ctx: SqliteRepoContext) {
  return {

  getWorkspaceById(workspaceId: WorkspaceId): Promise<Workspace | null> {
    return syncToPromise(() => {
      const row = ctx.db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
      return row ? mapWorkspaceRow(row) : null;
    });
  },

  listWorkspaceIds(): Promise<readonly WorkspaceId[]> {
    return syncToPromise(() =>
      ctx.db
        .select({ id: workspaces.id })
        .from(workspaces)
        .all()
        .map((row) => row.id as WorkspaceId),
    );
  },

  ensureWorkspace(input: CreateWorkspaceRecordInput): Promise<Workspace> {
    return ensureWorkspaceOp(ctx, input);
  },

  createWorkspace(input: CreateWorkspaceRecordInput): Promise<Workspace> {
    return createWorkspaceOp(ctx, input);
  },

  updateWorkspace(workspaceId: WorkspaceId, input: UpdateWorkspaceInput): Promise<Workspace> {
    return updateWorkspaceOp(ctx, workspaceId, input);
  },

  deleteWorkspace(workspaceId: WorkspaceId): Promise<void> {
    return deleteWorkspaceOp(ctx, workspaceId);
  },

  hasRegisteredUsers(): Promise<boolean> {
    return syncToPromise(() => {
      const row = ctx.db.select({ count: sql<number>`count(*)` }).from(users).get();
      return (row?.count ?? 0) > 0;
    });
  },

  claimWorkspaceOwnerIfUnset(
    workspaceId: WorkspaceId,
    ownerUserId: UserId | string,
  ): Promise<Workspace> {
    return claimWorkspaceOwnerIfUnsetOp(ctx, workspaceId, ownerUserId);
  },

  listWorkspacesForUser(userId: UserId | string): Promise<readonly WorkspaceMembershipSummary[]> {
    return listWorkspacesForUserOp(ctx, userId);
  },

  getWorkspaceMembership(workspaceId: WorkspaceId, userId: UserId): Promise<WorkspaceMember | null> {
    return getWorkspaceMembershipOp(ctx, workspaceId, userId);
  },

  upsertWorkspaceMember(
    workspaceId: WorkspaceId,
    userId: UserId,
    role: WorkspaceRole,
  ): Promise<WorkspaceMember> {
    return upsertWorkspaceMemberOp(ctx, workspaceId, userId, role);
  },

  listWorkspaceMembers(workspaceId: string): Promise<readonly WorkspaceMember[]> {
    return listWorkspaceMembersOp(ctx, workspaceId);
  },

  updateWorkspaceMemberRole(
    workspaceId: WorkspaceId,
    userId: UserId,
    role: WorkspaceRole,
  ): Promise<WorkspaceMember> {
    return updateWorkspaceMemberRoleOp(ctx, workspaceId, userId, role);
  },

  removeWorkspaceMember(workspaceId: WorkspaceId, userId: UserId): Promise<void> {
    return removeWorkspaceMemberOp(ctx, workspaceId, userId);
  },

  countWorkspaceOwners(workspaceId: WorkspaceId): Promise<number> {
    return countWorkspaceOwnersOp(ctx, workspaceId);
  },

  countRealWorkspaceMembers(workspaceId: WorkspaceId): Promise<number> {
    return countRealWorkspaceMembersOp(ctx, workspaceId);
  },

  createWorkspaceInvitation(input: CreateWorkspaceInvitationRepoInput): Promise<WorkspaceInvitation> {
    return createWorkspaceInvitationOp(ctx, input);
  },

  listWorkspaceInvitations(workspaceId: string): Promise<readonly WorkspaceInvitation[]> {
    return listWorkspaceInvitationsOp(ctx, workspaceId);
  },

  findWorkspaceInvitationByHash(tokenHash: string): Promise<WorkspaceInvitation | null> {
    return findWorkspaceInvitationByHashOp(ctx, tokenHash);
  },

  acceptWorkspaceInvitation(
    id: WorkspaceInvitationId | string,
    userId: UserId,
    nowIso?: string,
  ): Promise<WorkspaceInvitation | null> {
    return acceptWorkspaceInvitationOp(ctx, id, userId, nowIso);
  },

  revokeWorkspaceInvitation(
    workspaceId: WorkspaceId,
    id: WorkspaceInvitationId | string,
    nowIso?: string,
  ): Promise<WorkspaceInvitation> {
    return revokeWorkspaceInvitationOp(ctx, workspaceId, id, nowIso);
  },

  listUserSessions(
    userId: UserId,
    currentSessionId?: string | null,
  ): Promise<readonly UserSessionSummary[]> {
    return listUserSessionsOp(ctx, userId, currentSessionId);
  },

  revokeUserSession(userId: UserId, sessionId: string): Promise<boolean> {
    return revokeUserSessionOp(ctx, userId, sessionId);
  },

  listDocumentTemplates(
    workspaceId: WorkspaceId,
    kind?: DocumentKind,
  ): Promise<readonly DocumentTemplate[]> {
    return listDocumentTemplatesOp(ctx, workspaceId, kind);
  },

  getDocumentTemplateById(
    workspaceId: WorkspaceId,
    templateId: TemplateId | string,
  ): Promise<DocumentTemplate | null> {
    return getDocumentTemplateByIdOp(ctx, workspaceId, templateId);
  },

  getDefaultDailyTemplate(workspaceId: WorkspaceId): Promise<DocumentTemplate | null> {
    return getDefaultDailyTemplateOp(ctx, workspaceId);
  },

  createDocumentTemplate(
    workspaceId: WorkspaceId,
    input: CreateDocumentTemplateInput,
    options?: { readonly id?: string | undefined },
  ): Promise<DocumentTemplate> {
    return createDocumentTemplateOp(ctx, workspaceId, input, options);
  },

  updateDocumentTemplate(
    workspaceId: WorkspaceId,
    templateId: TemplateId | string,
    input: UpdateDocumentTemplateInput,
  ): Promise<DocumentTemplate> {
    return updateDocumentTemplateOp(ctx, workspaceId, templateId, input);
  },

  deleteDocumentTemplate(workspaceId: WorkspaceId, templateId: TemplateId | string): Promise<void> {
    return deleteDocumentTemplateOp(ctx, workspaceId, templateId);
  },
  };
}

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
import { users } from "../../schema/auth-sqlite.ts";
import { workspaces } from "../../schema/sqlite.ts";
import type {
  CreateWorkspaceInvitationRepoInput,
  CreateWorkspaceRecordInput,
  UpdateWorkspaceInput,
  WorkspaceRepo,
} from "../ports/workspace.port.ts";
import { syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";
import { mapWorkspaceRow } from "./mappers/workspace.ts";
import {
  acceptWorkspaceInvitationOp,
  createWorkspaceInvitationOp,
  findWorkspaceInvitationByHashOp,
  listUserSessionsOp,
  listWorkspaceInvitationsOp,
  revokeUserSessionOp,
  revokeWorkspaceInvitationOp,
} from "./workspace-invitations-sessions.ts";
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
} from "./workspace-membership-repo.ts";
import {
  createDocumentTemplateOp,
  deleteDocumentTemplateOp,
  getDefaultDailyTemplateOp,
  getDocumentTemplateByIdOp,
  listDocumentTemplatesOp,
  updateDocumentTemplateOp,
} from "./workspace-templates-views.ts";

export class SqliteWorkspaceRepo implements WorkspaceRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  getWorkspaceById(workspaceId: WorkspaceId): Promise<Workspace | null> {
    return syncToPromise(() => {
      const row = this.ctx.db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
      return row ? mapWorkspaceRow(row) : null;
    });
  }

  ensureWorkspace(input: CreateWorkspaceRecordInput): Promise<Workspace> {
    return ensureWorkspaceOp(this.ctx, input);
  }

  createWorkspace(input: CreateWorkspaceRecordInput): Promise<Workspace> {
    return createWorkspaceOp(this.ctx, input);
  }

  updateWorkspace(workspaceId: WorkspaceId, input: UpdateWorkspaceInput): Promise<Workspace> {
    return updateWorkspaceOp(this.ctx, workspaceId, input);
  }

  deleteWorkspace(workspaceId: WorkspaceId): Promise<void> {
    return deleteWorkspaceOp(this.ctx, workspaceId);
  }

  hasRegisteredUsers(): Promise<boolean> {
    return syncToPromise(() => {
      const row = this.ctx.db.select({ count: sql<number>`count(*)` }).from(users).get();
      return (row?.count ?? 0) > 0;
    });
  }

  claimWorkspaceOwnerIfUnset(
    workspaceId: WorkspaceId,
    ownerUserId: UserId | string,
  ): Promise<Workspace> {
    return claimWorkspaceOwnerIfUnsetOp(this.ctx, workspaceId, ownerUserId);
  }

  listWorkspacesForUser(userId: UserId | string): Promise<readonly WorkspaceMembershipSummary[]> {
    return listWorkspacesForUserOp(this.ctx, userId);
  }

  getWorkspaceMembership(workspaceId: WorkspaceId, userId: UserId): Promise<WorkspaceMember | null> {
    return getWorkspaceMembershipOp(this.ctx, workspaceId, userId);
  }

  upsertWorkspaceMember(
    workspaceId: WorkspaceId,
    userId: UserId,
    role: WorkspaceRole,
  ): Promise<WorkspaceMember> {
    return upsertWorkspaceMemberOp(this.ctx, workspaceId, userId, role);
  }

  listWorkspaceMembers(workspaceId: string): Promise<readonly WorkspaceMember[]> {
    return listWorkspaceMembersOp(this.ctx, workspaceId);
  }

  updateWorkspaceMemberRole(
    workspaceId: WorkspaceId,
    userId: UserId,
    role: WorkspaceRole,
  ): Promise<WorkspaceMember> {
    return updateWorkspaceMemberRoleOp(this.ctx, workspaceId, userId, role);
  }

  removeWorkspaceMember(workspaceId: WorkspaceId, userId: UserId): Promise<void> {
    return removeWorkspaceMemberOp(this.ctx, workspaceId, userId);
  }

  countWorkspaceOwners(workspaceId: WorkspaceId): Promise<number> {
    return countWorkspaceOwnersOp(this.ctx, workspaceId);
  }

  countRealWorkspaceMembers(workspaceId: WorkspaceId): Promise<number> {
    return countRealWorkspaceMembersOp(this.ctx, workspaceId);
  }

  createWorkspaceInvitation(input: CreateWorkspaceInvitationRepoInput): Promise<WorkspaceInvitation> {
    return createWorkspaceInvitationOp(this.ctx, input);
  }

  listWorkspaceInvitations(workspaceId: string): Promise<readonly WorkspaceInvitation[]> {
    return listWorkspaceInvitationsOp(this.ctx, workspaceId);
  }

  findWorkspaceInvitationByHash(tokenHash: string): Promise<WorkspaceInvitation | null> {
    return findWorkspaceInvitationByHashOp(this.ctx, tokenHash);
  }

  acceptWorkspaceInvitation(
    id: WorkspaceInvitationId | string,
    userId: UserId,
    nowIso?: string,
  ): Promise<WorkspaceInvitation | null> {
    return acceptWorkspaceInvitationOp(this.ctx, id, userId, nowIso);
  }

  revokeWorkspaceInvitation(
    workspaceId: WorkspaceId,
    id: WorkspaceInvitationId | string,
    nowIso?: string,
  ): Promise<WorkspaceInvitation> {
    return revokeWorkspaceInvitationOp(this.ctx, workspaceId, id, nowIso);
  }

  listUserSessions(
    userId: UserId,
    currentSessionId?: string | null,
  ): Promise<readonly UserSessionSummary[]> {
    return listUserSessionsOp(this.ctx, userId, currentSessionId);
  }

  revokeUserSession(userId: UserId, sessionId: string): Promise<boolean> {
    return revokeUserSessionOp(this.ctx, userId, sessionId);
  }

  listDocumentTemplates(
    workspaceId: WorkspaceId,
    kind?: DocumentKind,
  ): Promise<readonly DocumentTemplate[]> {
    return listDocumentTemplatesOp(this.ctx, workspaceId, kind);
  }

  getDocumentTemplateById(
    workspaceId: WorkspaceId,
    templateId: TemplateId | string,
  ): Promise<DocumentTemplate | null> {
    return getDocumentTemplateByIdOp(this.ctx, workspaceId, templateId);
  }

  getDefaultDailyTemplate(workspaceId: WorkspaceId): Promise<DocumentTemplate | null> {
    return getDefaultDailyTemplateOp(this.ctx, workspaceId);
  }

  createDocumentTemplate(
    workspaceId: WorkspaceId,
    input: CreateDocumentTemplateInput,
    options?: { readonly id?: string | undefined },
  ): Promise<DocumentTemplate> {
    return createDocumentTemplateOp(this.ctx, workspaceId, input, options);
  }

  updateDocumentTemplate(
    workspaceId: WorkspaceId,
    templateId: TemplateId | string,
    input: UpdateDocumentTemplateInput,
  ): Promise<DocumentTemplate> {
    return updateDocumentTemplateOp(this.ctx, workspaceId, templateId, input);
  }

  deleteDocumentTemplate(workspaceId: WorkspaceId, templateId: TemplateId | string): Promise<void> {
    return deleteDocumentTemplateOp(this.ctx, workspaceId, templateId);
  }
}

export function createSqliteWorkspaceRepo(ctx: SqliteRepoContext): WorkspaceRepo {
  return new SqliteWorkspaceRepo(ctx);
}

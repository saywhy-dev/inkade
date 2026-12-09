import { eq, sql } from "drizzle-orm";
import type {
  CreateDocumentTemplateInput,
  CreateSavedViewInput,
  DocumentKind,
  DocumentTemplate,
  SavedView,
  SavedViewId,
  TemplateId,
  UpdateDocumentTemplateInput,
  UpdateSavedViewInput,
  UserId,
  UserSessionSummary,
  Workspace,
  WorkspaceInvitation,
  WorkspaceInvitationId,
  WorkspaceMember,
  WorkspaceMembershipSummary,
  WorkspaceRole,
} from "@inkade/core";
import { users } from "../../schema/auth-sqlite.ts";
import { workspaces } from "../../schema/sqlite.ts";
import type {
  CreateWorkspaceRecordInput,
  CreateWorkspaceInvitationRepoInput,
  UpdateWorkspaceInput,
  WorkspaceRepo,
} from "../ports/workspace.port.ts";
import { syncToPromise, type SqliteRepoContext } from "./helpers.ts";
import { mapWorkspaceRow } from "./mappers/index.ts";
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
  createSavedViewOp,
  deleteDocumentTemplateOp,
  deleteSavedViewOp,
  getDefaultDailyTemplateOp,
  getDocumentTemplateByIdOp,
  getSavedViewByIdOp,
  listDocumentTemplatesOp,
  listSavedViewsOp,
  updateDocumentTemplateOp,
  updateSavedViewOp,
} from "./workspace-templates-views.ts";

export class SqliteWorkspaceRepo implements WorkspaceRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  getWorkspaceById(workspaceId: string): Promise<Workspace | null> {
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

  updateWorkspace(workspaceId: string, input: UpdateWorkspaceInput): Promise<Workspace> {
    return updateWorkspaceOp(this.ctx, workspaceId, input);
  }

  deleteWorkspace(workspaceId: string): Promise<void> {
    return deleteWorkspaceOp(this.ctx, workspaceId);
  }

  hasRegisteredUsers(): Promise<boolean> {
    return syncToPromise(() => {
      const row = this.ctx.db.select({ count: sql<number>`count(*)` }).from(users).get();
      return (row?.count ?? 0) > 0;
    });
  }

  claimWorkspaceOwnerIfUnset(
    workspaceId: string,
    ownerUserId: UserId | string,
  ): Promise<Workspace> {
    return claimWorkspaceOwnerIfUnsetOp(this.ctx, workspaceId, ownerUserId);
  }

  listWorkspacesForUser(userId: UserId | string): Promise<readonly WorkspaceMembershipSummary[]> {
    return listWorkspacesForUserOp(this.ctx, userId);
  }

  getWorkspaceMembership(
    workspaceId: string,
    userId: UserId | string,
  ): Promise<WorkspaceMember | null> {
    return getWorkspaceMembershipOp(this.ctx, workspaceId, userId);
  }

  upsertWorkspaceMember(
    workspaceId: string,
    userId: UserId | string,
    role: WorkspaceRole,
  ): Promise<WorkspaceMember> {
    return upsertWorkspaceMemberOp(this.ctx, workspaceId, userId, role);
  }

  listWorkspaceMembers(workspaceId: string): Promise<readonly WorkspaceMember[]> {
    return listWorkspaceMembersOp(this.ctx, workspaceId);
  }

  updateWorkspaceMemberRole(
    workspaceId: string,
    userId: UserId | string,
    role: WorkspaceRole,
  ): Promise<WorkspaceMember> {
    return updateWorkspaceMemberRoleOp(this.ctx, workspaceId, userId, role);
  }

  removeWorkspaceMember(workspaceId: string, userId: UserId | string): Promise<void> {
    return removeWorkspaceMemberOp(this.ctx, workspaceId, userId);
  }

  countWorkspaceOwners(workspaceId: string): Promise<number> {
    return countWorkspaceOwnersOp(this.ctx, workspaceId);
  }

  countRealWorkspaceMembers(workspaceId: string): Promise<number> {
    return countRealWorkspaceMembersOp(this.ctx, workspaceId);
  }

  createWorkspaceInvitation(
    input: CreateWorkspaceInvitationRepoInput,
  ): Promise<WorkspaceInvitation> {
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
    userId: UserId | string,
    nowIso?: string,
  ): Promise<WorkspaceInvitation | null> {
    return acceptWorkspaceInvitationOp(this.ctx, id, userId, nowIso);
  }

  revokeWorkspaceInvitation(
    workspaceId: string,
    id: WorkspaceInvitationId | string,
    nowIso?: string,
  ): Promise<WorkspaceInvitation> {
    return revokeWorkspaceInvitationOp(this.ctx, workspaceId, id, nowIso);
  }

  listUserSessions(
    userId: UserId | string,
    currentSessionId?: string | null,
  ): Promise<readonly UserSessionSummary[]> {
    return listUserSessionsOp(this.ctx, userId, currentSessionId);
  }

  revokeUserSession(userId: UserId | string, sessionId: string): Promise<boolean> {
    return revokeUserSessionOp(this.ctx, userId, sessionId);
  }

  listDocumentTemplates(
    workspaceId: string,
    kind?: DocumentKind,
  ): Promise<readonly DocumentTemplate[]> {
    return listDocumentTemplatesOp(this.ctx, workspaceId, kind);
  }

  getDocumentTemplateById(
    workspaceId: string,
    templateId: TemplateId | string,
  ): Promise<DocumentTemplate | null> {
    return getDocumentTemplateByIdOp(this.ctx, workspaceId, templateId);
  }

  getDefaultDailyTemplate(workspaceId: string): Promise<DocumentTemplate | null> {
    return getDefaultDailyTemplateOp(this.ctx, workspaceId);
  }

  createDocumentTemplate(
    workspaceId: string,
    input: CreateDocumentTemplateInput,
    options?: { readonly id?: string | undefined },
  ): Promise<DocumentTemplate> {
    return createDocumentTemplateOp(this.ctx, workspaceId, input, options);
  }

  updateDocumentTemplate(
    workspaceId: string,
    templateId: TemplateId | string,
    input: UpdateDocumentTemplateInput,
  ): Promise<DocumentTemplate> {
    return updateDocumentTemplateOp(this.ctx, workspaceId, templateId, input);
  }

  deleteDocumentTemplate(workspaceId: string, templateId: TemplateId | string): Promise<void> {
    return deleteDocumentTemplateOp(this.ctx, workspaceId, templateId);
  }

  listSavedViews(workspaceId: string): Promise<readonly SavedView[]> {
    return listSavedViewsOp(this.ctx, workspaceId);
  }

  getSavedViewById(
    workspaceId: string,
    viewId: SavedViewId | string,
  ): Promise<SavedView | null> {
    return getSavedViewByIdOp(this.ctx, workspaceId, viewId);
  }

  createSavedView(
    workspaceId: string,
    input: CreateSavedViewInput,
    options?: { readonly id?: string | undefined },
  ): Promise<SavedView> {
    return createSavedViewOp(this.ctx, workspaceId, input, options);
  }

  updateSavedView(
    workspaceId: string,
    viewId: SavedViewId | string,
    input: UpdateSavedViewInput,
  ): Promise<SavedView> {
    return updateSavedViewOp(this.ctx, workspaceId, viewId, input);
  }

  deleteSavedView(workspaceId: string, viewId: SavedViewId | string): Promise<void> {
    return deleteSavedViewOp(this.ctx, workspaceId, viewId);
  }
}

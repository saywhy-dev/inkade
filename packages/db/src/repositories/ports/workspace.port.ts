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
  WorkspaceId,
  WorkspaceInvitation,
  WorkspaceInvitationId,
  WorkspaceMember,
  WorkspaceMembershipSummary,
  WorkspaceRole,
} from "@inkade/core";

export interface CreateWorkspaceRecordInput {
  readonly id?: WorkspaceId | undefined;
  readonly slug: string;
  readonly name: string;
  readonly ownerUserId: UserId | string;
}

export interface UpdateWorkspaceInput {
  readonly name: string;
}

export interface CreateWorkspaceInvitationRepoInput {
  readonly id?: WorkspaceInvitationId | undefined;
  readonly workspaceId: WorkspaceId | string;
  readonly email: string;
  readonly role: WorkspaceRole;
  readonly tokenHash: string;
  readonly tokenPrefix: string;
  readonly invitedByUserId: UserId | string;
  readonly expiresAt: string;
}

export interface WorkspaceRepo {
  getWorkspaceById(workspaceId: WorkspaceId): Promise<Workspace | null>;
  ensureWorkspace(input: CreateWorkspaceRecordInput): Promise<Workspace>;
  createWorkspace(input: CreateWorkspaceRecordInput): Promise<Workspace>;
  updateWorkspace(workspaceId: WorkspaceId, input: UpdateWorkspaceInput): Promise<Workspace>;
  deleteWorkspace(workspaceId: WorkspaceId): Promise<void>;
  hasRegisteredUsers(): Promise<boolean>;
  claimWorkspaceOwnerIfUnset(workspaceId: WorkspaceId, ownerUserId: UserId | string): Promise<Workspace>;

  listWorkspacesForUser(userId: UserId | string): Promise<readonly WorkspaceMembershipSummary[]>;
  getWorkspaceMembership(
    workspaceId: WorkspaceId,
    userId: UserId,
  ): Promise<WorkspaceMember | null>;
  upsertWorkspaceMember(
    workspaceId: WorkspaceId,
    userId: UserId,
    role: WorkspaceRole,
  ): Promise<WorkspaceMember>;
  listWorkspaceMembers(workspaceId: string): Promise<readonly WorkspaceMember[]>;
  updateWorkspaceMemberRole(
    workspaceId: WorkspaceId,
    userId: UserId,
    role: WorkspaceRole,
  ): Promise<WorkspaceMember>;
  removeWorkspaceMember(workspaceId: WorkspaceId, userId: UserId): Promise<void>;
  countWorkspaceOwners(workspaceId: WorkspaceId): Promise<number>;
  countRealWorkspaceMembers(workspaceId: WorkspaceId): Promise<number>;

  createWorkspaceInvitation(
    input: CreateWorkspaceInvitationRepoInput,
  ): Promise<WorkspaceInvitation>;
  listWorkspaceInvitations(workspaceId: string): Promise<readonly WorkspaceInvitation[]>;
  findWorkspaceInvitationByHash(tokenHash: string): Promise<WorkspaceInvitation | null>;
  acceptWorkspaceInvitation(
    id: WorkspaceInvitationId | string,
    userId: UserId,
    nowIso?: string,
  ): Promise<WorkspaceInvitation | null>;
  revokeWorkspaceInvitation(
    workspaceId: WorkspaceId,
    id: WorkspaceInvitationId | string,
    nowIso?: string,
  ): Promise<WorkspaceInvitation>;

  listUserSessions(
    userId: UserId,
    currentSessionId?: string | null,
  ): Promise<readonly UserSessionSummary[]>;
  revokeUserSession(userId: UserId, sessionId: string): Promise<boolean>;

  listDocumentTemplates(
    workspaceId: WorkspaceId,
    kind?: DocumentKind,
  ): Promise<readonly DocumentTemplate[]>;
  getDocumentTemplateById(
    workspaceId: WorkspaceId,
    templateId: TemplateId | string,
  ): Promise<DocumentTemplate | null>;
  getDefaultDailyTemplate(workspaceId: WorkspaceId): Promise<DocumentTemplate | null>;
  createDocumentTemplate(
    workspaceId: WorkspaceId,
    input: CreateDocumentTemplateInput,
    options?: { readonly id?: string | undefined },
  ): Promise<DocumentTemplate>;
  updateDocumentTemplate(
    workspaceId: WorkspaceId,
    templateId: TemplateId | string,
    input: UpdateDocumentTemplateInput,
  ): Promise<DocumentTemplate>;
  deleteDocumentTemplate(workspaceId: WorkspaceId, templateId: TemplateId | string): Promise<void>;

  listSavedViews(workspaceId: string): Promise<readonly SavedView[]>;
  getSavedViewById(
    workspaceId: WorkspaceId,
    viewId: SavedViewId | string,
  ): Promise<SavedView | null>;
  createSavedView(
    workspaceId: WorkspaceId,
    input: CreateSavedViewInput,
    options?: { readonly id?: string | undefined },
  ): Promise<SavedView>;
  updateSavedView(
    workspaceId: WorkspaceId,
    viewId: SavedViewId | string,
    input: UpdateSavedViewInput,
  ): Promise<SavedView>;
  deleteSavedView(workspaceId: WorkspaceId, viewId: SavedViewId | string): Promise<void>;
}

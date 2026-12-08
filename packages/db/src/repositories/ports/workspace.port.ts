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

export interface CreateWorkspaceInput {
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
  getWorkspaceById(workspaceId: string): Promise<Workspace | null>;
  ensureWorkspace(input: CreateWorkspaceInput): Promise<Workspace>;
  createWorkspace(input: CreateWorkspaceInput): Promise<Workspace>;
  updateWorkspace(workspaceId: string, input: UpdateWorkspaceInput): Promise<Workspace>;
  deleteWorkspace(workspaceId: string): Promise<void>;
  hasRegisteredUsers(): Promise<boolean>;
  claimWorkspaceOwnerIfUnset(workspaceId: string, ownerUserId: UserId | string): Promise<Workspace>;

  listWorkspacesForUser(userId: UserId | string): Promise<readonly WorkspaceMembershipSummary[]>;
  getWorkspaceMembership(
    workspaceId: string,
    userId: UserId | string,
  ): Promise<WorkspaceMember | null>;
  upsertWorkspaceMember(
    workspaceId: string,
    userId: UserId | string,
    role: WorkspaceRole,
  ): Promise<WorkspaceMember>;
  listWorkspaceMembers(workspaceId: string): Promise<readonly WorkspaceMember[]>;
  updateWorkspaceMemberRole(
    workspaceId: string,
    userId: UserId | string,
    role: WorkspaceRole,
  ): Promise<WorkspaceMember>;
  removeWorkspaceMember(workspaceId: string, userId: UserId | string): Promise<void>;
  countWorkspaceOwners(workspaceId: string): Promise<number>;
  countRealWorkspaceMembers(workspaceId: string): Promise<number>;

  createWorkspaceInvitation(
    input: CreateWorkspaceInvitationRepoInput,
  ): Promise<WorkspaceInvitation>;
  listWorkspaceInvitations(workspaceId: string): Promise<readonly WorkspaceInvitation[]>;
  findWorkspaceInvitationByHash(tokenHash: string): Promise<WorkspaceInvitation | null>;
  acceptWorkspaceInvitation(
    id: WorkspaceInvitationId | string,
    userId: UserId | string,
    nowIso?: string,
  ): Promise<WorkspaceInvitation | null>;
  revokeWorkspaceInvitation(
    workspaceId: string,
    id: WorkspaceInvitationId | string,
    nowIso?: string,
  ): Promise<WorkspaceInvitation>;

  listUserSessions(
    userId: UserId | string,
    currentSessionId?: string | null,
  ): Promise<readonly UserSessionSummary[]>;
  revokeUserSession(userId: UserId | string, sessionId: string): Promise<boolean>;

  listDocumentTemplates(
    workspaceId: string,
    kind?: DocumentKind,
  ): Promise<readonly DocumentTemplate[]>;
  getDocumentTemplateById(
    workspaceId: string,
    templateId: TemplateId | string,
  ): Promise<DocumentTemplate | null>;
  getDefaultDailyTemplate(workspaceId: string): Promise<DocumentTemplate | null>;
  createDocumentTemplate(
    workspaceId: string,
    input: CreateDocumentTemplateInput,
    options?: { readonly id?: string | undefined },
  ): Promise<DocumentTemplate>;
  updateDocumentTemplate(
    workspaceId: string,
    templateId: TemplateId | string,
    input: UpdateDocumentTemplateInput,
  ): Promise<DocumentTemplate>;
  deleteDocumentTemplate(workspaceId: string, templateId: TemplateId | string): Promise<void>;

  listSavedViews(workspaceId: string): Promise<readonly SavedView[]>;
  getSavedViewById(
    workspaceId: string,
    viewId: SavedViewId | string,
  ): Promise<SavedView | null>;
  createSavedView(
    workspaceId: string,
    input: CreateSavedViewInput,
    options?: { readonly id?: string | undefined },
  ): Promise<SavedView>;
  updateSavedView(
    workspaceId: string,
    viewId: SavedViewId | string,
    input: UpdateSavedViewInput,
  ): Promise<SavedView>;
  deleteSavedView(workspaceId: string, viewId: SavedViewId | string): Promise<void>;
}

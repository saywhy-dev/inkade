import { z } from "zod";
import type {
  ApiTokenId,
  UserId,
  WorkspaceId,
  WorkspaceInvitationId,
} from "../ids.ts";
import type { ScopeEffectiveSummary, TokenScope } from "./scope.ts";
import type { Space } from "./space.ts";
import { defineLiteralSet } from "../domain-literals.ts";
import { WORKSPACE_ROLES, type WorkspaceRole } from "../domain-constants-pure.ts";
import type { AuditPrincipalKind } from "./common-pure.ts";

export { WORKSPACE_ROLES, type WorkspaceRole };
export const workspaceRoleSchema = z.enum(WORKSPACE_ROLES.values);

export const WORKSPACE_INVITATION_STATUSES = /*#__PURE__*/ defineLiteralSet([
  "pending",
  "accepted",
  "revoked",
  "expired",
]);
export type WorkspaceInvitationStatus = (typeof WORKSPACE_INVITATION_STATUSES.values)[number];
export const workspaceInvitationStatusSchema = z.enum(WORKSPACE_INVITATION_STATUSES.values);

export interface WorkspaceMember {
  readonly workspaceId: WorkspaceId;
  readonly userId: UserId;
  readonly email: string;
  readonly name: string;
  readonly role: WorkspaceRole;
  readonly joinedAt: string;
  readonly updatedAt: string;
}

export interface WorkspaceMembershipSummary {
  readonly workspaceId: WorkspaceId;
  readonly slug: string;
  readonly name: string;
  readonly role: WorkspaceRole;
  readonly ownerUserId: UserId;
  readonly memberCount: number;
  readonly createdAt: string;
}

export interface WorkspaceInvitation {
  readonly id: WorkspaceInvitationId;
  readonly workspaceId: WorkspaceId;
  readonly email: string;
  readonly role: WorkspaceRole;
  readonly tokenPrefix: string;
  readonly invitedByUserId: UserId;
  readonly expiresAt: string;
  readonly acceptedAt: string | null;
  readonly acceptedByUserId: UserId | null;
  readonly revokedAt: string | null;
  readonly createdAt: string;
}

export interface WorkspaceInvitationPreview {
  readonly workspaceId: WorkspaceId;
  readonly workspaceName: string;
  readonly workspaceSlug: string;
  readonly role: WorkspaceRole;
  readonly email: string;
  readonly expiresAt: string;
  readonly status: WorkspaceInvitationStatus;
}

export interface UserSessionSummary {
  readonly id: string;
  readonly ipAddress: string | null;
  readonly userAgent: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly expiresAt: string;
  readonly isCurrent: boolean;
}

export interface WhoAmIResponse {
  readonly workspaceId: WorkspaceId;
  readonly serverInstanceId?: string | undefined;
  readonly principalKind: AuditPrincipalKind;
  readonly tokenId: ApiTokenId | null;
  readonly tokenName: string;
  readonly userId: UserId | null;
  readonly scope: TokenScope;
  readonly visibleSpaces: readonly Space[];
  readonly effectiveSummary: ScopeEffectiveSummary;
  readonly workspaceRole?: WorkspaceRole | undefined;
  readonly workspaces?: readonly WorkspaceMembershipSummary[] | undefined;
}

export const createWorkspaceRequestSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z.string().trim().min(1).max(120).optional(),
});
export type CreateWorkspaceRequestInput = z.input<typeof createWorkspaceRequestSchema>;
export type ParsedCreateWorkspaceRequestInput = z.infer<typeof createWorkspaceRequestSchema>;

export const updateWorkspaceRequestSchema = z.object({
  name: z.string().trim().min(1).max(120),
});
export type UpdateWorkspaceRequestInput = z.input<typeof updateWorkspaceRequestSchema>;
export type ParsedUpdateWorkspaceRequestInput = z.infer<typeof updateWorkspaceRequestSchema>;

export const updateWorkspaceMemberRoleInputSchema = z.object({
  role: workspaceRoleSchema,
});
export type UpdateWorkspaceMemberRoleInput = z.infer<typeof updateWorkspaceMemberRoleInputSchema>;

export const createWorkspaceInvitationInputSchema = z.object({
  email: z.string().trim().email().max(320),
  role: workspaceRoleSchema.default("editor"),
  expiresInDays: z.number().int().min(1).max(30).optional(),
});
export type CreateWorkspaceInvitationInput = z.input<typeof createWorkspaceInvitationInputSchema>;
export type ParsedCreateWorkspaceInvitationInput = z.infer<
  typeof createWorkspaceInvitationInputSchema
>;

export const changePasswordInputSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: z.string().min(8).max(256),
});
export type ChangePasswordInput = z.infer<typeof changePasswordInputSchema>;

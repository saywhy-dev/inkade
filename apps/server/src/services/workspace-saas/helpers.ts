import { randomBytes } from "node:crypto";
import {
  assertWorkspaceRole,
  AUDIT_PRINCIPAL_KINDS,
  InkadeError,
  TOKEN_PERMISSIONS,
  WORKSPACE_INVITATION_STATUSES,
  WORKSPACE_ROLES,
  type TokenPermission,
  type WorkspaceId,
  type WorkspaceInvitation,
  type WorkspaceInvitationStatus,
  type WorkspaceMember,
  type WorkspaceRole,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../../types.ts";

export const DEFAULT_INVITATION_TTL_HOURS = 7 * 24;
const EXPLICIT_WORKSPACE_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

const NEW_WORKSPACE_DEFAULT_SPACES = [
  {
    slug: "daily",
    name: "Daily",
    icon: "CalendarDays",
    color: "amber",
    defaultKind: "outline" as const,
    sortOrder: 10,
  },
  {
    slug: "inbox",
    name: "Inbox",
    icon: "Inbox",
    color: "indigo",
    defaultKind: "clip" as const,
    sortOrder: 20,
  },
  {
    slug: "notes",
    name: "Notes",
    icon: "BookOpen",
    color: "emerald",
    defaultKind: "article" as const,
    sortOrder: 30,
  },
] as const;

function normalizeWorkspaceSlugBase(raw: string): string {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return normalized || "workspace";
}

export function generateUniqueWorkspaceSlug(label: string): string {
  return `${normalizeWorkspaceSlugBase(label)}-${randomBytes(4).toString("hex")}`;
}

export function resolveValidatedWorkspaceSlug(
  rawSlug: string | undefined,
  fallbackName: string,
): string {
  if (rawSlug === undefined) {
    return generateUniqueWorkspaceSlug(fallbackName);
  }
  const normalized = rawSlug.trim().toLowerCase();
  if (!EXPLICIT_WORKSPACE_SLUG_RE.test(normalized)) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Workspace slug must contain lowercase letters, numbers, and hyphens",
    );
  }
  return normalized;
}

export function resolveTokenDisplayRole(permission: TokenPermission): WorkspaceRole {
  if (permission === TOKEN_PERMISSIONS.byKey.Admin) return WORKSPACE_ROLES.byKey.Admin;
  if (permission === TOKEN_PERMISSIONS.byKey.Read) return WORKSPACE_ROLES.byKey.Viewer;
  return WORKSPACE_ROLES.byKey.Editor;
}

export function resolveInvitationStatus(
  invitation: WorkspaceInvitation,
  nowMs: number = Date.now(),
): WorkspaceInvitationStatus {
  if (invitation.acceptedAt !== null) return WORKSPACE_INVITATION_STATUSES.byKey.Accepted;
  if (invitation.revokedAt !== null) return WORKSPACE_INVITATION_STATUSES.byKey.Revoked;
  if (Date.parse(invitation.expiresAt) <= nowMs) return WORKSPACE_INVITATION_STATUSES.byKey.Expired;
  return WORKSPACE_INVITATION_STATUSES.byKey.Pending;
}

export function maskInvitationEmail(rawEmail: string): string {
  const trimmed = rawEmail.trim();
  if (!trimmed) return "";
  const atIndex = trimmed.indexOf("@");
  if (atIndex <= 0) return "***";
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

export function requireUserPrincipal(
  principal: Principal,
  action: string,
): Extract<Principal, { readonly kind: "user" }> {
  if (principal.kind !== AUDIT_PRINCIPAL_KINDS.byKey.User) {
    throw new InkadeError("FORBIDDEN", `Authenticated user session required for "${action}"`);
  }
  return principal;
}

export async function requireTargetWorkspaceMember(
  kernel: Pick<InkadeDbKernel, "workspaceAuth">,
  principal: Principal,
  workspaceId: WorkspaceId,
  minRole: WorkspaceRole,
  action: string,
): Promise<WorkspaceMember> {
  const user = requireUserPrincipal(principal, action);
  const membership = await kernel.workspaceAuth.getWorkspaceMembership(workspaceId, user.userId);
  if (!membership) {
    throw new InkadeError("FORBIDDEN", "Access to requested workspace is forbidden");
  }
  assertWorkspaceRole(membership.role, minRole, action);
  return membership;
}

export async function seedStandardWorkspaceSpaces(
  kernel: Pick<InkadeDbKernel, "workspaceAuth">,
  workspaceId: WorkspaceId,
): Promise<void> {
  for (const spc of NEW_WORKSPACE_DEFAULT_SPACES) {
    await kernel.workspaceAuth.createSpace(workspaceId, {
      parentId: null,
      name: spc.name,
      slug: spc.slug,
      icon: spc.icon,
      color: spc.color,
      defaultKind: spc.defaultKind,
      sortOrder: spc.sortOrder,
    });
  }
}

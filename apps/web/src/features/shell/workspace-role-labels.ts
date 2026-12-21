import type { WorkspaceRole } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { withBasePath } from "@inkade/editor/base-path";
import { WORKSPACE_ROLES } from "@inkade/core";

type TranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

export function getWorkspaceRoleLabel(role: WorkspaceRole, t: TranslateFn): string {
  switch (role) {
    case WORKSPACE_ROLES.byKey.Owner:
      return t("common.roleOwner");
    case WORKSPACE_ROLES.byKey.Admin:
      return t("common.roleAdmin");
    case WORKSPACE_ROLES.byKey.Editor:
      return t("common.roleEditor");
    case WORKSPACE_ROLES.byKey.Viewer:
      return t("common.roleViewer");
  }
}

export function buildWorkspaceInviteUrl(inviteToken: string): string {
  const path = withBasePath(`/invite/${encodeURIComponent(inviteToken)}`);
  if (typeof window === "undefined" || !window.location?.origin) {
    return path;
  }
  return `${window.location.origin}${path}`;
}

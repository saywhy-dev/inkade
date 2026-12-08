import type { WorkspaceRole } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { withBasePath } from "../../lib/base-path.ts";

type TranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

export function getWorkspaceRoleLabel(role: WorkspaceRole, t: TranslateFn): string {
  switch (role) {
    case "owner":
      return t("common.roleOwner");
    case "admin":
      return t("common.roleAdmin");
    case "editor":
      return t("common.roleEditor");
    case "viewer":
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

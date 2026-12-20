import { TOKEN_PERMISSIONS, type TokenPermission } from "@inkade/core";
import type { SharedI18nTranslateFn } from "./formatters.ts";

const PERMISSION_LABEL_KEYS: Readonly<
  Record<
    TokenPermission,
    | "common.permissionRead"
    | "common.permissionAppend"
    | "common.permissionWrite"
    | "common.permissionAdmin"
  >
> = {
  read: "common.permissionRead",
  append: "common.permissionAppend",
  write: "common.permissionWrite",
  admin: "common.permissionAdmin",
};

export function getPermissionLabels(
  translate: SharedI18nTranslateFn,
): Readonly<Record<TokenPermission, string>> {
  return {
    read: translate(PERMISSION_LABEL_KEYS.read),
    append: translate(PERMISSION_LABEL_KEYS.append),
    write: translate(PERMISSION_LABEL_KEYS.write),
    admin: translate(PERMISSION_LABEL_KEYS.admin),
  };
}

export function listPermissionOptions(
  translate: SharedI18nTranslateFn,
): ReadonlyArray<{ readonly value: TokenPermission; readonly label: string }> {
  const labels = getPermissionLabels(translate);
  return TOKEN_PERMISSIONS.values.map((value) => ({
    value,
    label: labels[value],
  }));
}

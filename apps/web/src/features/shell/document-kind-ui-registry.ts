import {
  DOCUMENT_KIND_CAPABILITIES,
  type DocumentKind,
  type DocumentKindCapabilities,
  TOKEN_PERMISSIONS,
  type TokenPermission,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";

export type ShellTranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

export type DocumentKindShortLabelKey =
  | "common.kindOutline"
  | "common.kindArticle"
  | "common.kindClip";

export type DocumentKindDetailedLabelKey =
  | "common.kindOutlineLabel"
  | "common.kindArticleLabel"
  | "common.kindClipLabel";

export type DocumentKindBadgeTone = "indigo" | "emerald" | "amber";

export interface DocumentKindUiSpec {
  readonly kind: DocumentKind;
  readonly contentEngine: DocumentKindCapabilities["contentEngine"];
  readonly capabilities: DocumentKindCapabilities;
  readonly labelKey: DocumentKindShortLabelKey;
  readonly detailedLabelKey: DocumentKindDetailedLabelKey;
  readonly badgeTone: DocumentKindBadgeTone;
  readonly iconKind: DocumentKind;
}

export const DOCUMENT_KIND_UI_REGISTRY: Readonly<Record<DocumentKind, DocumentKindUiSpec>> = {
  outline: {
    kind: "outline",
    contentEngine: DOCUMENT_KIND_CAPABILITIES.outline.contentEngine,
    capabilities: DOCUMENT_KIND_CAPABILITIES.outline,
    labelKey: "common.kindOutline",
    detailedLabelKey: "common.kindOutlineLabel",
    badgeTone: "indigo",
    iconKind: "outline",
  },
  article: {
    kind: "article",
    contentEngine: DOCUMENT_KIND_CAPABILITIES.article.contentEngine,
    capabilities: DOCUMENT_KIND_CAPABILITIES.article,
    labelKey: "common.kindArticle",
    detailedLabelKey: "common.kindArticleLabel",
    badgeTone: "emerald",
    iconKind: "article",
  },
  clip: {
    kind: "clip",
    contentEngine: DOCUMENT_KIND_CAPABILITIES.clip.contentEngine,
    capabilities: DOCUMENT_KIND_CAPABILITIES.clip,
    labelKey: "common.kindClip",
    detailedLabelKey: "common.kindClipLabel",
    badgeTone: "amber",
    iconKind: "clip",
  },
};

export type TokenPermissionLabelKey =
  | "common.permissionRead"
  | "common.permissionAppend"
  | "common.permissionWrite"
  | "common.permissionAdmin";

export const TOKEN_PERMISSION_LABEL_KEYS: Readonly<Record<TokenPermission, TokenPermissionLabelKey>> = {
  read: "common.permissionRead",
  append: "common.permissionAppend",
  write: "common.permissionWrite",
  admin: "common.permissionAdmin",
};

export function getDocumentKindLabel(
  kind: DocumentKind,
  translate: ShellTranslateFn,
  variant: "short" | "detailed" = "short",
): string {
  const spec = DOCUMENT_KIND_UI_REGISTRY[kind];
  return variant === "detailed" ? translate(spec.detailedLabelKey) : translate(spec.labelKey);
}

export function getDocumentKindLabels(
  translate: ShellTranslateFn,
  variant: "short" | "detailed" = "short",
): Readonly<Record<DocumentKind, string>> {
  return {
    outline: getDocumentKindLabel("outline", translate, variant),
    article: getDocumentKindLabel("article", translate, variant),
    clip: getDocumentKindLabel("clip", translate, variant),
  };
}

export function getPermissionLabel(
  permission: TokenPermission,
  translate: ShellTranslateFn,
): string {
  return translate(TOKEN_PERMISSION_LABEL_KEYS[permission]);
}

export function getPermissionLabels(
  translate: ShellTranslateFn,
): Readonly<Record<TokenPermission, string>> {
  return {
    read: getPermissionLabel("read", translate),
    append: getPermissionLabel("append", translate),
    write: getPermissionLabel("write", translate),
    admin: getPermissionLabel("admin", translate),
  };
}

export function listPermissionOptions(
  translate: ShellTranslateFn,
): ReadonlyArray<{ readonly value: TokenPermission; readonly label: string }> {
  return TOKEN_PERMISSIONS.map((permission) => ({
    value: permission,
    label: getPermissionLabel(permission, translate),
  }));
}

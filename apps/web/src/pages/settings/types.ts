import type { InkadeTranslationSchema } from "@inkade/i18n";

export type SettingsTranslationKey =
  `settings.${keyof InkadeTranslationSchema["settings"]}`;

export type SettingsCatalogTextKey =
  | SettingsTranslationKey
  | "tabs.enableLabel"
  | "tabs.enableDesc"
  | "scope.permissionLevel"
  | "scope.tagAllowlistOptional"
  | "aiToggle.showAiShortcutsTitle"
  | "aiToggle.showAiShortcutsDesc";

export type SettingsTrack = "personal" | "workspace";

/** Explicit effect scope displayed on every settings section for zero ambiguity. */
export type SettingsScopeKind = "device" | "personal" | "workspace";

/** Whether changes take effect immediately or require submitting a form. */
export type SettingsSaveMode = "instant" | "form" | "mixed";

export const SETTINGS_SCOPE_LABEL_KEYS: Readonly<Record<SettingsScopeKind, SettingsTranslationKey>> = {
  device: "settings.scopeBadgeDevice",
  personal: "settings.scopeBadgePersonal",
  workspace: "settings.scopeBadgeWorkspace",
};

export const SETTINGS_GROUPS = [
  "personal",
  "workspace",
  "contentOrg",
  "aiIntegrations",
  "dataSecurity",
] as const;
export type SettingsGroupId = (typeof SETTINGS_GROUPS)[number];

const PERSONAL_SETTINGS_SECTIONS = [
  "general",
  "appearance",
  "behavior",
  "account",
] as const;
export type PersonalSettingsSectionId = (typeof PERSONAL_SETTINGS_SECTIONS)[number];

const WORKSPACE_SETTINGS_SECTIONS = [
  "workspace",
  "spaces",
  "tags-templates",
  "capture",
  "publishing",
  "ai",
  "integrations",
  "tokens-scope",
  "sync",
  "storage-data",
  "security-audit",
] as const;
export type WorkspaceSettingsSectionId = (typeof WORKSPACE_SETTINGS_SECTIONS)[number];

export const SETTINGS_SECTIONS = [
  ...PERSONAL_SETTINGS_SECTIONS,
  ...WORKSPACE_SETTINGS_SECTIONS,
] as const;

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number];

export interface SettingsSectionMeta {
  readonly id: SettingsSectionId;
  readonly track: SettingsTrack;
  readonly scope: SettingsScopeKind;
  readonly saveMode?: SettingsSaveMode | undefined;
  readonly group: SettingsGroupId;
  readonly labelKey: SettingsTranslationKey;
  readonly descriptionKey: SettingsTranslationKey;
  readonly keywords: readonly string[];
}

export interface SettingsItemMeta {
  readonly id: string;
  readonly sectionId: SettingsSectionId;
  readonly labelKey: SettingsCatalogTextKey;
  readonly descriptionKey?: SettingsCatalogTextKey | undefined;
  readonly keywords: readonly string[];
}

export const DEFAULT_PERSONAL_SECTION: PersonalSettingsSectionId = "general";
export const DEFAULT_WORKSPACE_SECTION: WorkspaceSettingsSectionId = "workspace";
export const DEFAULT_SETTINGS_SECTION: SettingsSectionId = DEFAULT_PERSONAL_SECTION;

const SECTION_SET: ReadonlySet<string> = new Set(SETTINGS_SECTIONS);
const PERSONAL_SET: ReadonlySet<string> = new Set(PERSONAL_SETTINGS_SECTIONS);

export function isSettingsSection(value: unknown): value is SettingsSectionId {
  return typeof value === "string" && SECTION_SET.has(value);
}

export function isPersonalSettingsSection(value: unknown): value is PersonalSettingsSectionId {
  return typeof value === "string" && PERSONAL_SET.has(value);
}

const LEGACY_SECTION_ALIASES: Readonly<Record<string, SettingsSectionId>> = {
  intelligence: "ai",
  rag: "ai",
  shortcuts: "behavior",
  templates: "tags-templates",
  clipper: "capture",
  rss: "capture",
  webhook: "capture",
  webhooks: "capture",
  ingest: "capture",
  audio: "capture",
  briefings: "capture",
  "share-links": "publishing",
  connect: "integrations",
  tokens: "tokens-scope",
  "scope-rules": "tokens-scope",
  storage: "storage-data",
  backup: "storage-data",
  security: "security-audit",
  "audit-logs": "security-audit",
};

/** Returns true when `value` matches a canonical section ID or a known legacy alias. */
export function isValidOrAliasedSettingsSection(value?: string | null): boolean {
  if (!value) return true;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return true;
  return Boolean(LEGACY_SECTION_ALIASES[normalized]) || isSettingsSection(normalized);
}

/**
 * Resolves pre-rebuild hash-qualified legacy section deep links (such as `/settings/backup#mirror`)
 * before generic alias redirection can drop the hash segment.
 */
export function resolveLegacySettingsSectionTarget(
  rawSection: string | undefined,
  rawHash?: string,
): SettingsSectionId | null {
  if ((rawSection ?? "").trim().toLowerCase() !== "backup") return null;
  const hash = (rawHash ?? "").trim().replace(/^#/, "").trim().toLowerCase();
  return hash === "mirror" ? "sync" : null;
}

/**
 * Resolves a URL section slug into a canonical `SettingsSectionId` with full backward-compatible
 * alias redirection from pre-rebuild routes.
 */
export function resolveSettingsSection(value?: string | null): SettingsSectionId {
  if (!value) return DEFAULT_WORKSPACE_SECTION;
  const normalized = value.trim().toLowerCase();
  const aliased = LEGACY_SECTION_ALIASES[normalized];
  if (aliased) return aliased;
  return isSettingsSection(normalized) ? normalized : DEFAULT_WORKSPACE_SECTION;
}

import type { InkadeTranslationSchema } from "@inkade/i18n";

export type SettingsTranslationKey =
  `settings.${keyof InkadeTranslationSchema["settings"]}`;

export type SettingsCatalogTextKey =
  | SettingsTranslationKey
  | "tabs.enableLabel"
  | "tabs.enableDesc"
  | "scope.permissionLevel"
  | "scope.tagAllowlistOptional";

export const SETTINGS_GROUPS = [
  "personal",
  "workspace",
  "intelligence",
  "agentSecurity",
] as const;
export type SettingsGroupId = (typeof SETTINGS_GROUPS)[number];

export const SETTINGS_SECTIONS = [
  "appearance",
  "shortcuts",
  "account",
  "workspace",
  "spaces",
  "templates",
  "storage",
  "backup",
  "rag",
  "sync",
  "tokens",
  "scope-rules",
  "audit-logs",
  "security",
  "share-links",
] as const;

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number];

export interface SettingsSectionMeta {
  readonly id: SettingsSectionId;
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

export const DEFAULT_SETTINGS_SECTION: SettingsSectionId = "appearance";

const SECTION_SET: ReadonlySet<string> = new Set(SETTINGS_SECTIONS);

export function isSettingsSection(value: unknown): value is SettingsSectionId {
  return typeof value === "string" && SECTION_SET.has(value);
}

/**
 * Resolves a URL section slug into a canonical `SettingsSectionId`.
 * Keeps the legacy `intelligence` alias because E2E scenarios still visit `/settings/intelligence`.
 */
export function resolveSettingsSection(value?: string | null): SettingsSectionId {
  if (!value) return DEFAULT_SETTINGS_SECTION;
  const normalized = value.trim().toLowerCase();
  if (normalized === "intelligence") return "rag";
  return isSettingsSection(normalized) ? normalized : DEFAULT_SETTINGS_SECTION;
}

import type { SettingsCatalogTextKey, SettingsItemMeta, SettingsSectionId } from "./types.ts";

export type PreferenceDescriptorGroup =
  | "appearance-device"
  | "appearance-reading"
  | "shortcuts-behavior";

export interface PreferenceOptionDescriptor {
  readonly value: string;
  readonly labelKey: SettingsCatalogTextKey;
  readonly testDataAttr?: "data-motion-profile-option" | undefined;
}

interface PreferenceDescriptorBase {
  readonly id: string;
  readonly sectionId: SettingsSectionId;
  readonly descriptorGroup: PreferenceDescriptorGroup;
  readonly labelKey: SettingsCatalogTextKey;
  readonly descriptionKey?: SettingsCatalogTextKey | undefined;
  readonly keywords: readonly string[];
}

export interface SwitchPreferenceDescriptor extends PreferenceDescriptorBase {
  readonly control: "switch";
  readonly layout?: "vertical" | undefined;
  readonly showPaperPreview?: boolean | undefined;
}

export interface SegmentedPreferenceDescriptor extends PreferenceDescriptorBase {
  readonly control: "segmented";
  readonly options: readonly PreferenceOptionDescriptor[];
  readonly showMotionBadge?: boolean | undefined;
}

export type PreferenceSettingDescriptor =
  | SwitchPreferenceDescriptor
  | SegmentedPreferenceDescriptor;

/**
 * 80% layer: homogeneous preference rows rendered declaratively and indexed into settings search.
 */
export const PREFERENCE_SETTING_DESCRIPTORS: readonly PreferenceSettingDescriptor[] = [
  {
    id: "follow-system",
    sectionId: "appearance",
    descriptorGroup: "appearance-device",
    control: "switch",
    labelKey: "settings.followSystemTitle",
    descriptionKey: "settings.followSystemDesc",
    keywords: ["system", "os", "dark mode", "系统"],
  },
  {
    id: "language",
    sectionId: "appearance",
    descriptorGroup: "appearance-device",
    control: "segmented",
    labelKey: "settings.appearanceLanguageTitle",
    descriptionKey: "settings.appearanceLanguageDesc",
    keywords: ["language", "locale", "english", "chinese", "语言"],
    options: [
      { value: "zh-CN", labelKey: "settings.localeZhCn" },
      { value: "en-US", labelKey: "settings.localeEnUs" },
    ],
  },
  {
    id: "paper-mode",
    sectionId: "appearance",
    descriptorGroup: "appearance-reading",
    control: "switch",
    layout: "vertical",
    showPaperPreview: true,
    labelKey: "settings.appearancePaperTitle",
    descriptionKey: "settings.appearancePaperDesc",
    keywords: ["sepia", "paper", "warm", "暖纸", "阅读"],
  },
  {
    id: "reader-font",
    sectionId: "appearance",
    descriptorGroup: "appearance-reading",
    control: "segmented",
    labelKey: "settings.appearanceReaderFontTitle",
    descriptionKey: "settings.appearanceReaderFontDesc",
    keywords: ["font", "serif", "sans", "mono", "字体"],
    options: [
      { value: "sans", labelKey: "settings.readerFontSans" },
      { value: "serif", labelKey: "settings.readerFontSerif" },
      { value: "mono", labelKey: "settings.readerFontMono" },
    ],
  },
  {
    id: "reader-font-size",
    sectionId: "appearance",
    descriptorGroup: "appearance-reading",
    control: "segmented",
    labelKey: "settings.appearanceReaderFontSizeTitle",
    descriptionKey: "settings.appearanceReaderFontSizeDesc",
    keywords: ["font size", "text size", "字号"],
    options: [
      { value: "sm", labelKey: "settings.readerFontSizeSm" },
      { value: "base", labelKey: "settings.readerFontSizeBase" },
      { value: "lg", labelKey: "settings.readerFontSizeLg" },
    ],
  },
  {
    id: "reader-measure",
    sectionId: "appearance",
    descriptorGroup: "appearance-reading",
    control: "segmented",
    labelKey: "settings.appearanceReaderMeasureTitle",
    descriptionKey: "settings.appearanceReaderMeasureDesc",
    keywords: ["measure", "width", "columns", "栏宽"],
    options: [
      { value: "65ch", labelKey: "settings.measure65ch" },
      { value: "72ch", labelKey: "settings.measure72ch" },
      { value: "88ch", labelKey: "settings.measure88ch" },
      { value: "full", labelKey: "settings.measureFull" },
    ],
  },
  {
    id: "canvas-width",
    sectionId: "appearance",
    descriptorGroup: "appearance-reading",
    control: "segmented",
    labelKey: "settings.workspaceWidthTitle",
    descriptionKey: "settings.workspaceWidthDesc",
    keywords: ["fluid", "centered", "width", "画布宽度"],
    options: [
      { value: "fluid", labelKey: "settings.workspaceWidthFluid" },
      { value: "centered", labelKey: "settings.workspaceWidthCentered" },
    ],
  },
  {
    id: "workspace-tabs",
    sectionId: "appearance",
    descriptorGroup: "appearance-reading",
    control: "switch",
    labelKey: "tabs.enableLabel",
    descriptionKey: "tabs.enableDesc",
    keywords: ["tabs", "multi-tab", "标签页"],
  },
  {
    id: "shortcuts-motion",
    sectionId: "shortcuts",
    descriptorGroup: "shortcuts-behavior",
    control: "segmented",
    showMotionBadge: true,
    labelKey: "settings.motionProfileSettingTitle",
    descriptionKey: "settings.motionProfileSettingDesc",
    keywords: ["motion", "reduced", "animation", "减弱动效"],
    options: [
      { value: "comfort", labelKey: "settings.motionComfort", testDataAttr: "data-motion-profile-option" },
      {
        value: "reduced-pulse",
        labelKey: "settings.motionReducedPulse",
        testDataAttr: "data-motion-profile-option",
      },
    ],
  },
  {
    id: "hover-peek",
    sectionId: "shortcuts",
    descriptorGroup: "shortcuts-behavior",
    control: "switch",
    labelKey: "settings.hoverPeekTitle",
    descriptionKey: "settings.hoverPeekDesc",
    keywords: ["hover", "peek", "sidebar", "悬停", "侧栏"],
  },
];

export const NON_DESCRIPTOR_SETTING_ITEMS: readonly SettingsItemMeta[] = [
  { id: "shell-style", sectionId: "appearance", labelKey: "settings.appearanceShellTitle", descriptionKey: "settings.appearanceShellDesc", keywords: ["shell", "inset", "flush", "悬浮", "边框"] },
  { id: "surface-theme", sectionId: "appearance", labelKey: "settings.appearanceSurfaceTitle", descriptionKey: "settings.appearanceSurfaceDesc", keywords: ["theme", "dark", "light", "dimmed", "表面", "主题"] },
  { id: "accent-preset", sectionId: "appearance", labelKey: "settings.appearanceAccentTitle", descriptionKey: "settings.appearanceAccentDesc", keywords: ["accent", "color", "indigo", "sage", "强调色"] },
  { id: "ui-skin", sectionId: "appearance", labelKey: "settings.uiSkinTitle", descriptionKey: "settings.uiSkinDesc", keywords: ["skin", "control ui", "linear", "sketch", "cuicui", "xp", "皮肤"] },
  { id: "icon-pack", sectionId: "appearance", labelKey: "settings.iconPackTitle", descriptionKey: "settings.iconPackDesc", keywords: ["icon", "pack", "solar", "lucide", "phosphor", "pixel", "pixelart", "图标", "图标包"] },
  { id: "stream-rhythm", sectionId: "appearance", labelKey: "settings.appearanceStreamRhythmTitle", descriptionKey: "settings.appearanceStreamRhythmDesc", keywords: ["typeset", "motion", "rhythm", "排版", "动效"] },
  { id: "account-permission", sectionId: "account", labelKey: "scope.permissionLevel", keywords: ["permission", "admin", "write", "read", "权限"] },
  { id: "account-password", sectionId: "account", labelKey: "settings.accountPasswordTitle", descriptionKey: "settings.accountPasswordDesc", keywords: ["password", "change password", "security", "密码", "修改密码"] },
  { id: "account-sessions", sectionId: "account", labelKey: "settings.accountSessionsTitle", descriptionKey: "settings.accountSessionsDesc", keywords: ["sessions", "devices", "revoke", "ip", "会话", "设备"] },
  { id: "account-sign-out", sectionId: "account", labelKey: "settings.signOut", descriptionKey: "settings.signOutDesc", keywords: ["sign out", "logout", "token", "退出"] },
  { id: "workspace-rename", sectionId: "workspace", labelKey: "settings.workspaceNameTitle", descriptionKey: "settings.workspaceNameDesc", keywords: ["workspace", "rename", "tenant", "工作区", "重命名"] },
  { id: "workspace-members", sectionId: "workspace", labelKey: "settings.workspaceMembersTitle", descriptionKey: "settings.workspaceMembersDesc", keywords: ["members", "roles", "owner", "admin", "editor", "viewer", "成员", "角色"] },
  { id: "workspace-invitations", sectionId: "workspace", labelKey: "settings.workspaceInvitationsTitle", descriptionKey: "settings.workspaceInvitationsDesc", keywords: ["invite", "invitation", "link", "team", "邀请", "链接"] },
  { id: "archive-space", sectionId: "spaces", labelKey: "settings.archiveSpaceRowTitle", descriptionKey: "settings.archiveSpaceRowDesc", keywords: ["archive", "space", "归档", "空间"] },
  { id: "delete-template", sectionId: "templates", labelKey: "settings.deleteTemplateTitle", descriptionKey: "settings.deleteTemplateDesc", keywords: ["template", "delete", "daily", "模板"] },
  { id: "cleanup-orphans", sectionId: "storage", labelKey: "settings.cleanupOrphansTitle", keywords: ["orphan", "cleanup", "attachments", "孤儿", "附件"] },
  { id: "export-zip", sectionId: "backup", labelKey: "settings.exportZipRowTitle", descriptionKey: "settings.exportZipRowDesc", keywords: ["export", "zip", "backup", "导出", "备份"] },
  { id: "ai-enable", sectionId: "rag", labelKey: "settings.aiEnableTitle", descriptionKey: "settings.aiEnableDesc", keywords: ["ai", "gateway", "proxy", "rewrite", "开关", "网关"] },
  { id: "ai-provider", sectionId: "rag", labelKey: "settings.aiProviderTitle", descriptionKey: "settings.aiProviderDesc", keywords: ["provider", "ollama", "gateway", "模型服务"] },
  { id: "ai-endpoint", sectionId: "rag", labelKey: "settings.aiEndpointTitle", descriptionKey: "settings.aiEndpointDesc", keywords: ["endpoint", "base url", "model", "gateway", "ssrf", "接口"] },
  { id: "ai-api-key", sectionId: "rag", labelKey: "settings.aiApiKeyTitle", descriptionKey: "settings.aiApiKeyDesc", keywords: ["api key", "openai", "llm", "gateway", "模型"] },
  { id: "embedding-provider", sectionId: "rag", labelKey: "settings.embProviderLabel", descriptionKey: "settings.embProviderDesc", keywords: ["embedding", "vector", "向量"] },
  { id: "embedding-endpoint", sectionId: "rag", labelKey: "settings.embBaseUrlLabel", descriptionKey: "settings.embConfigDesc", keywords: ["embedding", "endpoint", "base url", "ollama", "openai", "向量地址"] },
  { id: "rag-reindex", sectionId: "rag", labelKey: "settings.ragDocCountTitle", descriptionKey: "settings.ragDocCountDesc", keywords: ["rag", "reindex", "search", "索引"] },
  { id: "sync-quota", sectionId: "sync", labelKey: "settings.syncQuotaTitle", descriptionKey: "settings.syncQuotaDesc", keywords: ["quota", "storage", "indexeddb", "配额"] },
  { id: "sync-clear-cache", sectionId: "sync", labelKey: "settings.syncClearTitle", descriptionKey: "settings.syncClearDesc", keywords: ["cache", "offline", "clear", "离线", "缓存"] },
  { id: "scope-autonomy", sectionId: "scope-rules", labelKey: "settings.scopePolicyPreviewTitle", descriptionKey: "settings.scopePolicyPreviewDesc", keywords: ["autonomy", "scope", "policy", "自治", "作用域"] },
  { id: "security-mode", sectionId: "security", labelKey: "settings.securityChecklistHeading", keywords: ["security", "csp", "sandbox", "安全", "沙箱"] },
];

export function deriveSettingsItemCatalog(
  descriptors: readonly PreferenceSettingDescriptor[],
  extraItems: readonly SettingsItemMeta[],
): readonly SettingsItemMeta[] {
  const seenIds = new Set<string>();
  const result: SettingsItemMeta[] = [];

  for (const descriptor of descriptors) {
    if (seenIds.has(descriptor.id)) continue;
    seenIds.add(descriptor.id);
    result.push({
      id: descriptor.id,
      sectionId: descriptor.sectionId,
      labelKey: descriptor.labelKey,
      descriptionKey: descriptor.descriptionKey,
      keywords: descriptor.keywords,
    });
  }

  for (const item of extraItems) {
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    result.push(item);
  }

  return result;
}

export const SETTINGS_ITEM_CATALOG: readonly SettingsItemMeta[] = deriveSettingsItemCatalog(
  PREFERENCE_SETTING_DESCRIPTORS,
  NON_DESCRIPTOR_SETTING_ITEMS,
);

export function filterSettingsItems(
  query: string,
  getLocalizedText?: (item: SettingsItemMeta) => string,
): readonly SettingsItemMeta[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];

  return SETTINGS_ITEM_CATALOG.filter((item) => {
    if (item.id.toLowerCase().includes(normalized)) return true;
    if (item.keywords.some((kw) => kw.toLowerCase().includes(normalized))) return true;
    if (getLocalizedText && getLocalizedText(item).toLowerCase().includes(normalized)) return true;
    return false;
  });
}

import type { SettingsCatalogTextKey, SettingsItemMeta, SettingsSectionId } from "./types.ts";

export type PreferenceDescriptorGroup =
  | "personal-general"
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
}

export interface SelectPreferenceDescriptor extends PreferenceDescriptorBase {
  readonly control: "select";
  readonly options: readonly PreferenceOptionDescriptor[];
  readonly showMotionBadge?: boolean | undefined;
}

export type PreferenceSettingDescriptor =
  | SwitchPreferenceDescriptor
  | SelectPreferenceDescriptor;

/**
 * Declarative personal preference rows (single source of truth for rendering + search indexing).
 * Every control uses compact right-aligned Select/Switch and applies immediately.
 */
export const PREFERENCE_SETTING_DESCRIPTORS: readonly PreferenceSettingDescriptor[] = [
  {
    id: "language",
    sectionId: "general",
    descriptorGroup: "personal-general",
    control: "select",
    labelKey: "settings.appearanceLanguageTitle",
    descriptionKey: "settings.appearanceLanguageDesc",
    keywords: ["language", "locale", "english", "chinese", "语言"],
    options: [
      { value: "zh-CN", labelKey: "settings.localeZhCn" },
      { value: "en-US", labelKey: "settings.localeEnUs" },
    ],
  },
  {
    id: "workspace-tabs",
    sectionId: "general",
    descriptorGroup: "personal-general",
    control: "switch",
    labelKey: "tabs.enableLabel",
    descriptionKey: "tabs.enableDesc",
    keywords: ["tabs", "multi-tab", "标签页"],
  },
  {
    id: "paper-mode",
    sectionId: "appearance",
    descriptorGroup: "appearance-reading",
    control: "switch",
    labelKey: "settings.appearancePaperTitle",
    descriptionKey: "settings.appearancePaperDesc",
    keywords: ["sepia", "paper", "warm", "暖纸", "阅读"],
  },
  {
    id: "reader-font",
    sectionId: "appearance",
    descriptorGroup: "appearance-reading",
    control: "select",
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
    control: "select",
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
    control: "select",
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
    control: "select",
    labelKey: "settings.workspaceWidthTitle",
    descriptionKey: "settings.workspaceWidthDesc",
    keywords: ["fluid", "centered", "width", "画布宽度"],
    options: [
      { value: "fluid", labelKey: "settings.workspaceWidthFluid" },
      { value: "centered", labelKey: "settings.workspaceWidthCentered" },
    ],
  },
  {
    id: "shortcuts-motion",
    sectionId: "behavior",
    descriptorGroup: "shortcuts-behavior",
    control: "select",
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
    sectionId: "behavior",
    descriptorGroup: "shortcuts-behavior",
    control: "switch",
    labelKey: "settings.hoverPeekTitle",
    descriptionKey: "settings.hoverPeekDesc",
    keywords: ["hover", "peek", "sidebar", "悬停", "侧栏"],
  },
  {
    id: "show-ai-shortcuts",
    sectionId: "behavior",
    descriptorGroup: "shortcuts-behavior",
    control: "switch",
    labelKey: "aiToggle.showAiShortcutsTitle",
    descriptionKey: "settings.behaviorAiShortcutsPersonalNote",
    keywords: ["ai", "shortcuts", "agent", "dispatch", "ai 入口", "快捷", "个人偏好", "隐藏"],
  },
];

export const NON_DESCRIPTOR_SETTING_ITEMS: readonly SettingsItemMeta[] = [
  { id: "default-home", sectionId: "general", labelKey: "settings.generalDefaultHomeTitle", descriptionKey: "settings.generalDefaultHomeDesc", keywords: ["home", "startup", "landing", "首页", "启动"] },
  { id: "week-start", sectionId: "general", labelKey: "settings.generalWeekStartTitle", descriptionKey: "settings.generalWeekStartDesc", keywords: ["week", "monday", "sunday", "calendar", "周一", "周日"] },
  { id: "send-key", sectionId: "general", labelKey: "settings.generalSendKeyTitle", descriptionKey: "settings.generalSendKeyDesc", keywords: ["enter", "send", "submit", "快捷键", "发送"] },
  { id: "surface-theme", sectionId: "appearance", labelKey: "settings.appearanceSurfaceTitle", descriptionKey: "settings.appearanceSurfaceDesc", keywords: ["theme", "dark", "light", "dimmed", "system", "主题", "系统"] },
  { id: "shell-style", sectionId: "appearance", labelKey: "settings.appearanceShellTitle", descriptionKey: "settings.appearanceShellDesc", keywords: ["shell", "inset", "flush", "悬浮", "边框"] },
  { id: "accent-preset", sectionId: "appearance", labelKey: "settings.appearanceAccentTitle", descriptionKey: "settings.appearanceAccentDesc", keywords: ["accent", "color", "indigo", "sage", "强调色"] },
  { id: "ui-skin", sectionId: "appearance", labelKey: "settings.uiSkinTitle", descriptionKey: "settings.uiSkinDesc", keywords: ["skin", "control ui", "inkade", "minimal", "linear", "皮肤"] },
  { id: "icon-pack", sectionId: "appearance", labelKey: "settings.iconPackTitle", descriptionKey: "settings.iconPackDesc", keywords: ["icon", "pack", "solar", "lucide", "phosphor", "图标包"] },
  { id: "stream-rhythm", sectionId: "appearance", labelKey: "settings.appearanceTypesetLabel", descriptionKey: "settings.appearanceStreamRhythmDesc", keywords: ["typeset", "rhythm", "density", "排版"] },
  { id: "account-permission", sectionId: "account", labelKey: "scope.permissionLevel", keywords: ["permission", "admin", "write", "read", "权限"] },
  { id: "account-password", sectionId: "account", labelKey: "settings.accountPasswordTitle", descriptionKey: "settings.accountPasswordDesc", keywords: ["password", "change password", "密码", "修改密码"] },
  { id: "account-sessions", sectionId: "account", labelKey: "settings.accountSessionsTitle", descriptionKey: "settings.accountSessionsDesc", keywords: ["sessions", "devices", "revoke", "ip", "会话", "设备"] },
  { id: "account-sign-out", sectionId: "account", labelKey: "settings.signOut", descriptionKey: "settings.signOutDesc", keywords: ["sign out", "logout", "退出"] },
  { id: "workspace-rename", sectionId: "workspace", labelKey: "settings.workspaceNameTitle", descriptionKey: "settings.workspaceNameDesc", keywords: ["workspace", "rename", "tenant", "工作区", "重命名"] },
  { id: "workspace-members", sectionId: "workspace", labelKey: "settings.workspaceMembersTitle", descriptionKey: "settings.workspaceMembersDesc", keywords: ["members", "roles", "owner", "admin", "editor", "viewer", "成员", "角色"] },
  { id: "workspace-invitations", sectionId: "workspace", labelKey: "settings.workspaceInvitationsTitle", descriptionKey: "settings.workspaceInvitationsDesc", keywords: ["invite", "invitation", "link", "team", "邀请", "链接"] },
  { id: "workflow-states", sectionId: "workspace", labelKey: "settings.workflowStatesTitle", descriptionKey: "settings.workflowStatesDesc", keywords: ["workflow", "state", "status", "kanban", "工作流", "状态", "看板"] },
  { id: "archive-space", sectionId: "spaces", labelKey: "settings.archiveSpaceRowTitle", descriptionKey: "settings.archiveSpaceRowDesc", keywords: ["archive", "space", "归档", "空间"] },
  { id: "delete-template", sectionId: "tags-templates", labelKey: "settings.deleteTemplateTitle", descriptionKey: "settings.deleteTemplateDesc", keywords: ["template", "tags", "delete", "daily", "模板", "标签"] },
  { id: "ai-enable", sectionId: "ai", labelKey: "settings.aiEnableTitle", descriptionKey: "settings.aiEnableDesc", keywords: ["ai", "gateway", "proxy", "rewrite", "开关", "网关"] },
  { id: "ai-provider", sectionId: "ai", labelKey: "settings.aiProviderTitle", descriptionKey: "settings.aiProviderDesc", keywords: ["provider", "ollama", "gateway", "模型服务"] },
  { id: "ai-endpoint", sectionId: "ai", labelKey: "settings.aiEndpointTitle", descriptionKey: "settings.aiEndpointDesc", keywords: ["endpoint", "base url", "model", "gateway", "ssrf", "接口"] },
  { id: "ai-api-key", sectionId: "ai", labelKey: "settings.aiApiKeyTitle", descriptionKey: "settings.aiApiKeyDesc", keywords: ["api key", "openai", "llm", "gateway", "模型"] },
  { id: "embedding-provider", sectionId: "ai", labelKey: "settings.embProviderLabel", descriptionKey: "settings.embProviderDesc", keywords: ["embedding", "vector", "向量"] },
  { id: "embedding-endpoint", sectionId: "ai", labelKey: "settings.embBaseUrlLabel", descriptionKey: "settings.embConfigDesc", keywords: ["embedding", "endpoint", "base url", "ollama", "openai", "向量地址"] },
  { id: "rag-engine", sectionId: "ai", labelKey: "settings.ragModeEngineLabel", descriptionKey: "settings.ragEngineDesc", keywords: ["vector", "compact", "hybrid", "bm25", "fts5", "rrf", "engine", "检索引擎", "混合检索", "向量"] },
  { id: "rag-doc-count", sectionId: "ai", labelKey: "settings.ragDocCountTitle", descriptionKey: "settings.ragDocCountDesc", keywords: ["doc count", "corpus", "documents", "stats", "文档规模", "文档数", "统计"] },
  { id: "rag-reindex", sectionId: "ai", labelKey: "settings.ragReindexTitle", descriptionKey: "settings.ragReindexDesc", keywords: ["rag", "reindex", "search", "索引"] },
  { id: "integrations-mcp", sectionId: "integrations", labelKey: "settings.itemsMcpTitle", descriptionKey: "settings.itemsMcpDesc", keywords: ["mcp", "claude", "codex", "cursor", "connect", "bridge", "context pack", "连接 ai", "宿主"] },
  { id: "integrations-connected-agents", sectionId: "integrations", labelKey: "settings.connectedAgentsTitle", descriptionKey: "settings.connectedAgentsDesc", keywords: ["agent", "kill switch", "guardrail", "revoke", "token", "护栏", "熔断", "已连接"] },
  { id: "integrations-bridge-diagnostics", sectionId: "integrations", labelKey: "settings.integrationsDiagnosticsTitle", descriptionKey: "settings.integrationsDiagnosticsDesc", keywords: ["diagnostics", "bridge", "sessions", "doctor", "telemetry", "排障", "诊断", "会话"] },
  { id: "integrations-context-packs", sectionId: "integrations", labelKey: "settings.integrationsContextPacksTitle", descriptionKey: "settings.integrationsContextPacksDesc", keywords: ["context pack", "pack", "bundle", "budget", "mcp", "上下文包", "上下文", "预算"] },
  { id: "integrations-clipper", sectionId: "capture", labelKey: "settings.itemsClipperTitle", descriptionKey: "settings.itemsClipperDesc", keywords: ["clipper", "extension", "clip", "browser", "配对", "扩展", "剪藏"] },
  { id: "integrations-briefings", sectionId: "capture", labelKey: "settings.itemsBriefingsTitle", descriptionKey: "settings.itemsBriefingsDesc", keywords: ["briefing", "digest", "cron", "schedule", "简报", "定时"] },
  { id: "integrations-rss", sectionId: "capture", labelKey: "settings.itemsRssTitle", descriptionKey: "settings.itemsRssDesc", keywords: ["rss", "feed", "subscribe", "订阅", "信息源"] },
  { id: "integrations-webhook", sectionId: "capture", labelKey: "settings.itemsWebhookTitle", descriptionKey: "settings.itemsWebhookDesc", keywords: ["webhook", "push", "payload", "推送", "回调"] },
  { id: "integrations-audio", sectionId: "capture", labelKey: "settings.itemsAudioTitle", descriptionKey: "settings.itemsAudioDesc", keywords: ["audio", "transcribe", "whisper", "音频", "转写"] },
  { id: "sync-markdown-mirror", sectionId: "sync", labelKey: "settings.itemsMarkdownMirrorTitle", descriptionKey: "settings.itemsMarkdownMirrorDesc", keywords: ["mirror", "markdown", "export", "folder", "镜像", "导出"] },
  { id: "publishing-share-links", sectionId: "publishing", labelKey: "settings.itemsShareLinksTitle", descriptionKey: "settings.itemsShareLinksDesc", keywords: ["share", "link", "public", "revoke", "分享", "链接", "公开"] },
  { id: "security-audit-logs", sectionId: "security-audit", labelKey: "settings.itemsAuditLogsTitle", descriptionKey: "settings.itemsAuditLogsDesc", keywords: ["audit", "logs", "allowed", "denied", "审计", "日志"] },
  { id: "tags-management", sectionId: "tags-templates", labelKey: "settings.itemsTagsTitle", descriptionKey: "settings.itemsTagsDesc", keywords: ["tags", "rename", "merge", "cleanup", "标签", "标签治理", "重命名", "合并"] },
  { id: "scope-autonomy", sectionId: "tokens-scope", labelKey: "settings.scopePolicyPreviewTitle", descriptionKey: "settings.scopePolicyPreviewDesc", keywords: ["autonomy", "scope", "token", "policy", "rules", "自治", "作用域", "令牌"] },
  { id: "scope-matcher", sectionId: "tokens-scope", labelKey: "settings.scopeMatcherToggle", descriptionKey: "settings.liveMatcherDesc", keywords: ["match tester", "match", "tester", "scope rule", "glob", "repo", "path", "匹配", "测试器", "路径"] },
  { id: "sync-quota", sectionId: "sync", labelKey: "settings.syncQuotaTitle", descriptionKey: "settings.syncQuotaDesc", keywords: ["quota", "storage", "sqlite", "opfs", "mirror", "配额", "镜像"] },
  { id: "sync-clear-cache", sectionId: "sync", labelKey: "settings.syncClearTitle", descriptionKey: "settings.syncClearDesc", keywords: ["cache", "offline", "clear", "离线", "缓存"] },
  { id: "cleanup-orphans", sectionId: "storage-data", labelKey: "settings.cleanupOrphansTitle", keywords: ["orphan", "cleanup", "attachments", "孤儿", "附件"] },
  { id: "export-zip", sectionId: "storage-data", labelKey: "settings.exportZipRowTitle", descriptionKey: "settings.exportZipRowDesc", keywords: ["export", "zip", "backup", "import", "migration", "导出", "导入", "备份"] },
  { id: "security-mode", sectionId: "security-audit", labelKey: "settings.securityChecklistHeading", keywords: ["security", "csp", "sandbox", "audit", "logs", "安全", "沙箱", "审计"] },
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
  allowedSectionIds?: ReadonlySet<SettingsSectionId>,
): readonly SettingsItemMeta[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];

  return SETTINGS_ITEM_CATALOG.filter((item) => {
    if (allowedSectionIds && !allowedSectionIds.has(item.sectionId)) return false;
    if (item.id.toLowerCase().includes(normalized)) return true;
    if (item.keywords.some((kw) => kw.toLowerCase().includes(normalized))) return true;
    if (getLocalizedText && getLocalizedText(item).toLowerCase().includes(normalized)) return true;
    return false;
  });
}

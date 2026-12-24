import {
  ArchiveRestoreIcon,
  BoltIcon,
  CloudDownloadIcon,
  CodeFileIcon,
  FolderKanbanIcon,
  KeyIcon,
  Link2Icon,
  PaletteIcon,
  ServerUpdateIcon,
  SettingsIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  UserCheckIcon,
  UsersIcon,
} from "@inkade/ui/icons";
import { type ComponentType, createElement, type ReactElement } from "react";
import { lazyNamed } from "../../router/lazy-named.ts";
import {
  SETTINGS_GROUPS,
  type SettingsGroupId,
  type SettingsSectionId,
  type SettingsSectionMeta,
  type SettingsTrack,
  type SettingsTranslationKey,
} from "./types.ts";

const LazyPersonalGeneralSettings = lazyNamed(() => import("./PersonalGeneralSettings.tsx"), "PersonalGeneralSettings");
const LazyAppearanceSettings = lazyNamed(() => import("./AppearanceSettings.tsx"), "AppearanceSettings");
const LazyPersonalBehaviorSettings = lazyNamed(() => import("./PersonalBehaviorSettings.tsx"), "PersonalBehaviorSettings");
const LazyAccountSettings = lazyNamed(() => import("./AccountSettings.tsx"), "AccountSettings");
const LazyWorkspaceSettings = lazyNamed(() => import("./WorkspaceSettings.tsx"), "WorkspaceSettings");
const LazySpacesSettings = lazyNamed(() => import("./SpacesSettings.tsx"), "SpacesSettings");
const LazyTagsTemplatesSettings = lazyNamed(() => import("./TagsTemplatesSettings.tsx"), "TagsTemplatesSettings");
const LazyCaptureSettings = lazyNamed(() => import("./CaptureSettings.tsx"), "CaptureSettings");
const LazyShareLinksSettings = lazyNamed(() => import("./ShareLinksSettings.tsx"), "ShareLinksSettings");
const LazyIntelligenceSettings = lazyNamed(() => import("./IntelligenceSettings.tsx"), "IntelligenceSettings");
const LazyIntegrationsSettings = lazyNamed(() => import("./IntegrationsSettings.tsx"), "IntegrationsSettings");
const LazyTokensAndScopeSettings = lazyNamed(() => import("./TokensAndScopeSettings.tsx"), "TokensAndScopeSettings");
const LazySyncAndMirrorSettings = lazyNamed(() => import("./SyncAndMirrorSettings.tsx"), "SyncAndMirrorSettings");
const LazyStorageAndDataSettings = lazyNamed(() => import("./StorageAndDataSettings.tsx"), "StorageAndDataSettings");
const LazySecurityAndAuditSettings = lazyNamed(() => import("./SecurityAndAuditSettings.tsx"), "SecurityAndAuditSettings");

export interface SettingsSectionRenderContext {
  readonly onNavigateSection?: ((section: SettingsSectionId) => void) | undefined;
}

export interface SettingsSectionEntry extends SettingsSectionMeta {
  readonly Icon: ComponentType<{ className?: string }>;
  readonly render: (ctx: SettingsSectionRenderContext) => ReactElement;
}

export const GROUP_LABEL_KEYS: Readonly<Record<SettingsGroupId, SettingsTranslationKey>> = {
  personal: "settings.groupPersonal",
  workspace: "settings.groupWorkspace",
  contentOrg: "settings.groupContentOrg",
  aiIntegrations: "settings.groupAiIntegrations",
  dataSecurity: "settings.groupDataSecurity",
};

/** High-frequency sections pinned above the 15-section directory for 1-click access. */
export const FREQUENT_SETTINGS_SECTIONS: readonly SettingsSectionId[] = [
  "appearance",
  "sync",
  "integrations",
  "account",
];

/**
 * Dual-track Single Section Registry:
 * - Track A (`personal`, 4 tabs): lightweight Preferences modal (General / Appearance / Behavior / Account)
 * - Track B (`workspace`, 11 pages): full-page Workspace Settings (Workspace / Content / AI & Integrations / Data & Security)
 */
export const SETTINGS_SECTION_REGISTRY: readonly SettingsSectionEntry[] = [
  // Track A — Personal Preferences (Modal)
  {
    id: "general",
    track: "personal",
    scope: "personal",
    saveMode: "instant",
    group: "personal",
    labelKey: "settings.sectionGeneralLabel",
    descriptionKey: "settings.sectionGeneralDesc",
    keywords: ["general", "language", "locale", "home", "startup", "tabs", "week", "send", "enter", "accidental", "通用", "语言", "首页", "标签页", "回车", "误发", "周起始日"],
    Icon: SettingsIcon,
    render: () => createElement(LazyPersonalGeneralSettings),
  },
  {
    id: "appearance",
    track: "personal",
    scope: "device",
    saveMode: "instant",
    group: "personal",
    labelKey: "settings.sectionAppearanceLabel",
    descriptionKey: "settings.sectionAppearanceDesc",
    keywords: [
      "appearance", "theme", "dark", "light", "dimmed", "inset", "flush", "shell", "surface",
      "system", "accent", "skin", "icon", "sepia", "paper", "font", "serif", "sans", "measure", "reset", "sample",
      "外观", "主题", "壳层", "强调色", "皮肤", "图标包", "暖纸", "字体", "栏宽", "护眼", "深色", "浅色", "样张", "恢复默认",
    ],
    Icon: PaletteIcon,
    render: () => createElement(LazyAppearanceSettings),
  },
  {
    id: "behavior",
    track: "personal",
    scope: "personal",
    saveMode: "instant",
    group: "personal",
    labelKey: "settings.sectionBehaviorLabel",
    descriptionKey: "settings.sectionBehaviorDesc",
    keywords: ["behavior", "motion", "reduced", "hover", "peek", "sidebar", "customize", "badges", "ai shortcuts", "restore", "touch", "行为", "动效", "侧栏", "悬停", "隐藏", "角标", "恢复", "触屏", "减弱动画"],
    Icon: SlidersHorizontalIcon,
    render: () => createElement(LazyPersonalBehaviorSettings),
  },
  {
    id: "account",
    track: "personal",
    scope: "personal",
    saveMode: "mixed",
    group: "personal",
    labelKey: "settings.sectionAccountLabel",
    descriptionKey: "settings.sectionAccountDesc",
    keywords: ["account", "session", "profile", "whoami", "permissions", "password", "devices", "sign out", "logout", "token", "账号", "密码", "会话", "设备", "退出", "权限", "登录态"],
    Icon: UserCheckIcon,
    render: () => createElement(LazyAccountSettings),
  },

  // Track B — Workspace Settings (Full Page)
  {
    id: "workspace",
    track: "workspace",
    scope: "workspace",
    saveMode: "mixed",
    group: "workspace",
    labelKey: "settings.sectionWorkspaceLabel",
    descriptionKey: "settings.sectionWorkspaceDesc",
    keywords: ["workspace", "members", "roles", "owner", "admin", "invite", "invitations", "team", "workflow", "states", "migrate", "delete", "工作区", "成员", "角色", "邀请", "流程状态", "迁移", "删除库"],
    Icon: UsersIcon,
    render: () => createElement(LazyWorkspaceSettings),
  },
  {
    id: "spaces",
    track: "workspace",
    scope: "workspace",
    saveMode: "mixed",
    group: "contentOrg",
    labelKey: "settings.sectionSpacesLabel",
    descriptionKey: "settings.sectionSpacesDesc",
    keywords: ["spaces", "hierarchy", "folders", "icon", "color", "archive", "restore", "parent", "duplicate", "空间", "图标", "配色", "归档", "恢复", "父级", "同名"],
    Icon: FolderKanbanIcon,
    render: () => createElement(LazySpacesSettings),
  },
  {
    id: "tags-templates",
    track: "workspace",
    scope: "workspace",
    saveMode: "mixed",
    group: "contentOrg",
    labelKey: "settings.sectionTagsTemplatesLabel",
    descriptionKey: "settings.sectionTagsTemplatesDesc",
    keywords: ["tags", "templates", "daily", "markdown", "variables", "rename", "merge", "allowlist", "标签", "模板", "每日", "重命名", "合并", "文档模板", "变量"],
    Icon: CodeFileIcon,
    render: () => createElement(LazyTagsTemplatesSettings),
  },
  {
    id: "capture",
    track: "workspace",
    scope: "workspace",
    saveMode: "mixed",
    group: "contentOrg",
    labelKey: "settings.sectionCaptureLabel",
    descriptionKey: "settings.sectionCaptureDesc",
    keywords: ["capture", "ingest", "clipper", "rss", "webhook", "audio", "transcribe", "briefings", "schedule", "cron", "采集", "导入", "剪藏", "订阅", "简报", "语音", "定时简报", "自动来源"],
    Icon: CloudDownloadIcon,
    render: () => createElement(LazyCaptureSettings),
  },
  {
    id: "publishing",
    track: "workspace",
    scope: "workspace",
    saveMode: "mixed",
    group: "contentOrg",
    labelKey: "settings.sectionShareLinksLabel",
    descriptionKey: "settings.sectionShareLinksDesc",
    keywords: ["share", "links", "public", "garden", "site", "revoke", "分享", "链接", "公开", "数字花园"],
    Icon: Link2Icon,
    render: () => createElement(LazyShareLinksSettings),
  },
  {
    id: "ai",
    track: "workspace",
    scope: "workspace",
    saveMode: "form",
    group: "aiIntegrations",
    labelKey: "settings.sectionRagLabel",
    descriptionKey: "settings.sectionRagDesc",
    keywords: ["ai", "rag", "hybrid", "semantic", "embedding", "vector", "llm", "gateway", "reindex", "builtin", "privacy", "智能", "内置", "内置智能", "检索", "向量", "模型", "语义搜索", "关闭AI"],
    Icon: SparklesIcon,
    render: () => createElement(LazyIntelligenceSettings),
  },
  {
    id: "integrations",
    track: "workspace",
    scope: "workspace",
    saveMode: "mixed",
    group: "aiIntegrations",
    labelKey: "settings.sectionIntegrationsLabel",
    descriptionKey: "settings.sectionIntegrationsDesc",
    keywords: ["connect", "agent", "mcp", "claude", "codex", "cursor", "opencode", "guardrail", "kill switch", "context pack", "外部", "连接", "集成", "熔断"],
    Icon: BoltIcon,
    render: (ctx) => createElement(LazyIntegrationsSettings, { onNavigateSection: ctx.onNavigateSection }),
  },
  {
    id: "tokens-scope",
    track: "workspace",
    scope: "workspace",
    saveMode: "mixed",
    group: "aiIntegrations",
    labelKey: "settings.sectionTokensScopeLabel",
    descriptionKey: "settings.sectionTokensScopeDesc",
    keywords: ["tokens", "api", "bearer", "scope", "rules", "repo", "git", "autonomy", "revoke", "密钥", "令牌", "作用域", "规则"],
    Icon: KeyIcon,
    render: (ctx) => createElement(LazyTokensAndScopeSettings, { onNavigateSection: ctx.onNavigateSection }),
  },
  {
    id: "sync",
    track: "workspace",
    scope: "device",
    saveMode: "instant",
    group: "dataSecurity",
    labelKey: "settings.sectionSyncLabel",
    descriptionKey: "settings.sectionSyncDesc",
    keywords: ["sync", "offline", "indexeddb", "outbox", "replica", "conflict", "mirror", "markdown", "离线", "同步", "镜像"],
    Icon: ServerUpdateIcon,
    render: () => createElement(LazySyncAndMirrorSettings),
  },
  {
    id: "storage-data",
    track: "workspace",
    scope: "workspace",
    saveMode: "mixed",
    group: "dataSecurity",
    labelKey: "settings.sectionStorageDataLabel",
    descriptionKey: "settings.sectionStorageDataDesc",
    keywords: ["storage", "attachments", "orphan", "cleanup", "backup", "export", "import", "zip", "migration", "runtime", "topology", "worker", "queue", "存储", "附件", "导入", "导出", "备份", "运行拓扑", "队列"],
    Icon: ArchiveRestoreIcon,
    render: () => createElement(LazyStorageAndDataSettings),
  },
  {
    id: "security-audit",
    track: "workspace",
    scope: "workspace",
    saveMode: "mixed",
    group: "dataSecurity",
    labelKey: "settings.sectionSecurityAuditLabel",
    descriptionKey: "settings.sectionSecurityAuditDesc",
    keywords: ["security", "sandbox", "csp", "audit", "logs", "allowed", "denied", "安全", "沙箱", "审计", "日志"],
    Icon: ShieldCheckIcon,
    render: () => createElement(LazySecurityAndAuditSettings),
  },
];

export const SETTINGS_SECTION_MAP: ReadonlyMap<SettingsSectionId, SettingsSectionEntry> = new Map(
  SETTINGS_SECTION_REGISTRY.map((entry) => [entry.id, entry]),
);

export function getSettingsSectionEntry(section: SettingsSectionId): SettingsSectionEntry {
  return SETTINGS_SECTION_MAP.get(section) ?? SETTINGS_SECTION_REGISTRY[0]!;
}

export function getSettingsSectionsForTrack(track?: SettingsTrack): readonly SettingsSectionEntry[] {
  if (!track) return SETTINGS_SECTION_REGISTRY;
  return SETTINGS_SECTION_REGISTRY.filter((entry) => entry.track === track);
}

export function filterSettingsSections(
  query: string,
  getLocalizedText?: (meta: SettingsSectionMeta) => string,
  track?: SettingsTrack,
): readonly SettingsSectionEntry[] {
  const pool = getSettingsSectionsForTrack(track);
  const normalized = query.trim().toLowerCase();
  if (!normalized) return pool;

  return pool.filter((meta) => {
    if (meta.id.toLowerCase().includes(normalized)) return true;
    if (meta.keywords.some((kw) => kw.toLowerCase().includes(normalized))) return true;
    if (getLocalizedText && getLocalizedText(meta).toLowerCase().includes(normalized)) return true;
    return false;
  });
}

export function groupSettingsSections<T extends SettingsSectionMeta>(
  sections: readonly T[],
): ReadonlyArray<{
  readonly group: SettingsGroupId;
  readonly items: readonly T[];
}> {
  const groups: Array<{
    readonly group: SettingsGroupId;
    readonly items: readonly T[];
  }> = [];

  for (const group of SETTINGS_GROUPS) {
    const items = sections.filter((item) => item.group === group);
    if (items.length > 0) {
      groups.push({ group, items });
    }
  }
  return groups;
}

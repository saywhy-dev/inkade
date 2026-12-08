import {
  ArchiveRestoreIcon,
  CodeFileIcon,
  DocumentTextIcon,
  FolderKanbanIcon,
  KeyboardIcon,
  KeyIcon,
  Link2Icon,
  PaletteIcon,
  ServerUpdateIcon,
  ShieldCheckIcon,
  ShieldKeyholeIcon,
  SparklesIcon,
  SsdIcon,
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
  type SettingsTranslationKey,
} from "./types.ts";

const LazyAppearanceSettings = lazyNamed(
  () => import("./AppearanceSettings.tsx"),
  "AppearanceSettings",
);
const LazyShortcutsSettings = lazyNamed(
  () => import("./ShortcutsSettings.tsx"),
  "ShortcutsSettings",
);
const LazyAccountSettings = lazyNamed(() => import("./AccountSettings.tsx"), "AccountSettings");
const LazyWorkspaceSettings = lazyNamed(
  () => import("./WorkspaceSettings.tsx"),
  "WorkspaceSettings",
);
const LazySpacesSettings = lazyNamed(() => import("./SpacesSettings.tsx"), "SpacesSettings");
const LazyTemplatesSettings = lazyNamed(
  () => import("./TemplatesSettings.tsx"),
  "TemplatesSettings",
);
const LazyStorageSettings = lazyNamed(() => import("./StorageSettings.tsx"), "StorageSettings");
const LazyBackupSettings = lazyNamed(() => import("./BackupSettings.tsx"), "BackupSettings");
const LazyIntelligenceSettings = lazyNamed(
  () => import("./IntelligenceSettings.tsx"),
  "IntelligenceSettings",
);
const LazyOfflineSyncSettings = lazyNamed(
  () => import("./OfflineSyncSettings.tsx"),
  "OfflineSyncSettings",
);
const LazyTokensSettings = lazyNamed(() => import("./TokensSettings.tsx"), "TokensSettings");
const LazyScopeRulesSettings = lazyNamed(
  () => import("./ScopeRulesSettings.tsx"),
  "ScopeRulesSettings",
);
const LazyAuditLogsSettings = lazyNamed(
  () => import("./AuditLogsSettings.tsx"),
  "AuditLogsSettings",
);
const LazySecuritySettings = lazyNamed(() => import("./SecuritySettings.tsx"), "SecuritySettings");
const LazyShareLinksSettings = lazyNamed(
  () => import("./ShareLinksSettings.tsx"),
  "ShareLinksSettings",
);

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
  intelligence: "settings.groupIntelligence",
  agentSecurity: "settings.groupAgentSecurity",
};

/**
 * Layer 1 Single Section Registry: unifies section metadata, search keywords, navigation icons,
 * and O(1) lazy section rendering (shared with CommandPalette actions).
 */
export const SETTINGS_SECTION_REGISTRY: readonly SettingsSectionEntry[] = [
  {
    id: "appearance",
    group: "personal",
    labelKey: "settings.sectionAppearanceLabel",
    descriptionKey: "settings.sectionAppearanceDesc",
    keywords: [
      "appearance", "theme", "dark", "light", "dimmed", "inset", "flush", "shell", "surface",
      "system", "accent", "indigo", "sage", "terracotta", "mono", "sepia", "paper", "font",
      "serif", "sans", "measure", "language", "locale", "license", "attribution", "solar",
      "cc by 4.0", "外观", "主题", "壳层", "悬浮", "柔光", "强调色", "暖纸", "字体", "栏宽", "语言", "署名", "开源许可",
    ],
    Icon: PaletteIcon,
    render: () => createElement(LazyAppearanceSettings),
  },
  {
    id: "shortcuts",
    group: "personal",
    labelKey: "settings.sectionShortcutsLabel",
    descriptionKey: "settings.sectionShortcutsDesc",
    keywords: ["shortcuts", "keyboard", "hotkeys", "keybindings", "hover", "peek", "sidebar", "behavior", "快捷键", "悬停", "侧栏"],
    Icon: KeyboardIcon,
    render: () => createElement(LazyShortcutsSettings),
  },
  {
    id: "account",
    group: "personal",
    labelKey: "settings.sectionAccountLabel",
    descriptionKey: "settings.sectionAccountDesc",
    keywords: ["account", "session", "profile", "whoami", "principal", "permissions", "password", "devices", "sign out", "logout", "账号", "密码", "会话", "设备", "权限", "退出"],
    Icon: UserCheckIcon,
    render: () => createElement(LazyAccountSettings),
  },
  {
    id: "workspace",
    group: "workspace",
    labelKey: "settings.sectionWorkspaceLabel",
    descriptionKey: "settings.sectionWorkspaceDesc",
    keywords: ["workspace", "members", "roles", "owner", "admin", "invite", "invitations", "team", "saas", "工作区", "成员", "角色", "邀请", "团队"],
    Icon: UsersIcon,
    render: () => createElement(LazyWorkspaceSettings),
  },
  {
    id: "spaces",
    group: "workspace",
    labelKey: "settings.sectionSpacesLabel",
    descriptionKey: "settings.sectionSpacesDesc",
    keywords: ["spaces", "hierarchy", "folders", "icon", "color", "palette", "archive", "空间", "图标", "配色", "归档"],
    Icon: FolderKanbanIcon,
    render: () => createElement(LazySpacesSettings),
  },
  {
    id: "templates",
    group: "workspace",
    labelKey: "settings.sectionTemplatesLabel",
    descriptionKey: "settings.sectionTemplatesDesc",
    keywords: ["templates", "daily", "markdown", "variables", "default", "模板", "每日"],
    Icon: CodeFileIcon,
    render: () => createElement(LazyTemplatesSettings),
  },
  {
    id: "storage",
    group: "workspace",
    labelKey: "settings.sectionStorageLabel",
    descriptionKey: "settings.sectionStorageDesc",
    keywords: ["storage", "attachments", "media", "tags", "orphan", "cleanup", "存储", "附件", "标签", "孤儿", "清理"],
    Icon: SsdIcon,
    render: () => createElement(LazyStorageSettings),
  },
  {
    id: "backup",
    group: "workspace",
    labelKey: "settings.sectionBackupLabel",
    descriptionKey: "settings.sectionBackupDesc",
    keywords: ["backup", "export", "import", "zip", "markdown", "备份", "导出", "导入"],
    Icon: ArchiveRestoreIcon,
    render: () => createElement(LazyBackupSettings),
  },
  {
    id: "rag",
    group: "intelligence",
    labelKey: "settings.sectionRagLabel",
    descriptionKey: "settings.sectionRagDesc",
    keywords: ["rag", "hybrid", "semantic", "search", "embedding", "vector", "bm25", "rrf", "reindex", "intelligence", "语义", "检索", "索引", "向量", "重建"],
    Icon: SparklesIcon,
    render: () => createElement(LazyIntelligenceSettings),
  },
  {
    id: "sync",
    group: "intelligence",
    labelKey: "settings.sectionSyncLabel",
    descriptionKey: "settings.sectionSyncDesc",
    keywords: ["sync", "offline", "indexeddb", "outbox", "replica", "conflict", "cache", "quota", "离线", "同步", "副本", "冲突", "缓存", "配额"],
    Icon: ServerUpdateIcon,
    render: () => createElement(LazyOfflineSyncSettings),
  },
  {
    id: "tokens",
    group: "agentSecurity",
    labelKey: "settings.sectionTokensLabel",
    descriptionKey: "settings.sectionTokensDesc",
    keywords: ["tokens", "api", "mcp", "bearer", "scope", "revoke", "claude", "codex", "cursor", "agent", "密钥", "吊销"],
    Icon: KeyIcon,
    render: () => createElement(LazyTokensSettings),
  },
  {
    id: "scope-rules",
    group: "agentSecurity",
    labelKey: "settings.sectionScopeRulesLabel",
    descriptionKey: "settings.sectionScopeRulesDesc",
    keywords: ["scope", "rules", "project", "repo", "git", "remote", "glob", "matcher", "tester", "规则", "仓库", "匹配"],
    Icon: ShieldKeyholeIcon,
    render: () => createElement(LazyScopeRulesSettings),
  },
  {
    id: "audit-logs",
    group: "agentSecurity",
    labelKey: "settings.sectionAuditLogsLabel",
    descriptionKey: "settings.sectionAuditLogsDesc",
    keywords: ["audit", "logs", "security", "allowed", "denied", "mcp", "rest", "审计", "日志", "拦截"],
    Icon: DocumentTextIcon,
    render: () => createElement(LazyAuditLogsSettings),
  },
  {
    id: "security",
    group: "agentSecurity",
    labelKey: "settings.sectionSecurityLabel",
    descriptionKey: "settings.sectionSecurityDesc",
    keywords: ["security", "sandbox", "artifact", "dual-origin", "same-site", "csp", "cookie", "安全", "沙箱", "隔离"],
    Icon: ShieldCheckIcon,
    render: () => createElement(LazySecuritySettings),
  },
  {
    id: "share-links",
    group: "agentSecurity",
    labelKey: "settings.sectionShareLinksLabel",
    descriptionKey: "settings.sectionShareLinksDesc",
    keywords: ["share", "links", "public", "readonly", "revoke", "expires", "分享", "链接", "公开", "吊销"],
    Icon: Link2Icon,
    render: () => createElement(LazyShareLinksSettings),
  },
];

export const SETTINGS_SECTION_MAP: ReadonlyMap<SettingsSectionId, SettingsSectionEntry> = new Map(
  SETTINGS_SECTION_REGISTRY.map((entry) => [entry.id, entry]),
);

export function getSettingsSectionEntry(section: SettingsSectionId): SettingsSectionEntry {
  return SETTINGS_SECTION_MAP.get(section) ?? SETTINGS_SECTION_REGISTRY[0]!;
}

export function filterSettingsSections(
  query: string,
  getLocalizedText?: (meta: SettingsSectionMeta) => string,
): readonly SettingsSectionEntry[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return SETTINGS_SECTION_REGISTRY;

  return SETTINGS_SECTION_REGISTRY.filter((meta) => {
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

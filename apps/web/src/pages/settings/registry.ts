import { ArchiveUpMinimalisticIcon } from "@solar-icons/react/linear/archive-up-minimalistic";
import { CodeFileIcon } from "@solar-icons/react/linear/code-file";
import { DocumentTextIcon } from "@solar-icons/react/linear/document-text";
import { FolderKanbanIcon } from "@solar-icons/react/linear/folder-kanban";
import { KeyboardIcon } from "@solar-icons/react/linear/keyboard";
import { KeyMinimalisticIcon } from "@solar-icons/react/linear/key-minimalistic";
import { LinkMinimalistic2Icon } from "@solar-icons/react/linear/link-minimalistic-2";
import { PaletteIcon } from "@solar-icons/react/linear/palette";
import { ServerSquareUpdateIcon } from "@solar-icons/react/linear/server-square-update";
import { ShieldCheckIcon } from "@solar-icons/react/linear/shield-check";
import { ShieldKeyholeIcon } from "@solar-icons/react/linear/shield-keyhole";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { SsdRoundIcon } from "@solar-icons/react/linear/ssd-round";
import { UserCheckIcon } from "@solar-icons/react/linear/user-check";
import { type ComponentType, createElement, type ReactElement } from "react";
import { AccountSettings } from "./AccountSettings.tsx";
import { AppearanceSettings } from "./AppearanceSettings.tsx";
import { AuditLogsSettings } from "./AuditLogsSettings.tsx";
import { BackupSettings } from "./BackupSettings.tsx";
import { IntelligenceSettings } from "./IntelligenceSettings.tsx";
import { OfflineSyncSettings } from "./OfflineSyncSettings.tsx";
import { ScopeRulesSettings } from "./ScopeRulesSettings.tsx";
import { SecuritySettings } from "./SecuritySettings.tsx";
import { ShareLinksSettings } from "./ShareLinksSettings.tsx";
import { ShortcutsSettings } from "./ShortcutsSettings.tsx";
import { SpacesSettings } from "./SpacesSettings.tsx";
import { StorageSettings } from "./StorageSettings.tsx";
import { TemplatesSettings } from "./TemplatesSettings.tsx";
import { TokensSettings } from "./TokensSettings.tsx";
import {
  SETTINGS_GROUPS,
  type SettingsGroupId,
  type SettingsSectionId,
  type SettingsSectionMeta,
  type SettingsTranslationKey,
} from "./types.ts";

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
 * and O(1) section rendering (shared with Batch 3B CommandPalette actions).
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
    render: () => createElement(AppearanceSettings),
  },
  {
    id: "shortcuts",
    group: "personal",
    labelKey: "settings.sectionShortcutsLabel",
    descriptionKey: "settings.sectionShortcutsDesc",
    keywords: ["shortcuts", "keyboard", "hotkeys", "keybindings", "hover", "peek", "sidebar", "behavior", "快捷键", "悬停", "侧栏"],
    Icon: KeyboardIcon,
    render: () => createElement(ShortcutsSettings),
  },
  {
    id: "account",
    group: "personal",
    labelKey: "settings.sectionAccountLabel",
    descriptionKey: "settings.sectionAccountDesc",
    keywords: ["account", "session", "profile", "whoami", "principal", "permissions", "sign out", "logout", "账号", "会话", "权限", "退出"],
    Icon: UserCheckIcon,
    render: () => createElement(AccountSettings),
  },
  {
    id: "spaces",
    group: "workspace",
    labelKey: "settings.sectionSpacesLabel",
    descriptionKey: "settings.sectionSpacesDesc",
    keywords: ["spaces", "hierarchy", "folders", "icon", "color", "palette", "archive", "空间", "图标", "配色", "归档"],
    Icon: FolderKanbanIcon,
    render: () => createElement(SpacesSettings),
  },
  {
    id: "templates",
    group: "workspace",
    labelKey: "settings.sectionTemplatesLabel",
    descriptionKey: "settings.sectionTemplatesDesc",
    keywords: ["templates", "daily", "markdown", "variables", "default", "模板", "每日"],
    Icon: CodeFileIcon,
    render: () => createElement(TemplatesSettings),
  },
  {
    id: "storage",
    group: "workspace",
    labelKey: "settings.sectionStorageLabel",
    descriptionKey: "settings.sectionStorageDesc",
    keywords: ["storage", "attachments", "media", "tags", "orphan", "cleanup", "存储", "附件", "标签", "孤儿", "清理"],
    Icon: SsdRoundIcon,
    render: () => createElement(StorageSettings),
  },
  {
    id: "backup",
    group: "workspace",
    labelKey: "settings.sectionBackupLabel",
    descriptionKey: "settings.sectionBackupDesc",
    keywords: ["backup", "export", "import", "zip", "markdown", "备份", "导出", "导入"],
    Icon: ArchiveUpMinimalisticIcon,
    render: () => createElement(BackupSettings),
  },
  {
    id: "rag",
    group: "intelligence",
    labelKey: "settings.sectionRagLabel",
    descriptionKey: "settings.sectionRagDesc",
    keywords: ["rag", "hybrid", "semantic", "search", "embedding", "vector", "bm25", "rrf", "reindex", "intelligence", "语义", "检索", "索引", "向量", "重建"],
    Icon: SparklesIcon,
    render: () => createElement(IntelligenceSettings),
  },
  {
    id: "sync",
    group: "intelligence",
    labelKey: "settings.sectionSyncLabel",
    descriptionKey: "settings.sectionSyncDesc",
    keywords: ["sync", "offline", "yjs", "indexeddb", "crdt", "cache", "quota", "离线", "同步", "缓存", "配额"],
    Icon: ServerSquareUpdateIcon,
    render: () => createElement(OfflineSyncSettings),
  },
  {
    id: "tokens",
    group: "agentSecurity",
    labelKey: "settings.sectionTokensLabel",
    descriptionKey: "settings.sectionTokensDesc",
    keywords: ["tokens", "api", "mcp", "bearer", "scope", "revoke", "claude", "codex", "cursor", "agent", "密钥", "吊销"],
    Icon: KeyMinimalisticIcon,
    render: () => createElement(TokensSettings),
  },
  {
    id: "scope-rules",
    group: "agentSecurity",
    labelKey: "settings.sectionScopeRulesLabel",
    descriptionKey: "settings.sectionScopeRulesDesc",
    keywords: ["scope", "rules", "project", "repo", "git", "remote", "glob", "matcher", "tester", "规则", "仓库", "匹配"],
    Icon: ShieldKeyholeIcon,
    render: () => createElement(ScopeRulesSettings),
  },
  {
    id: "audit-logs",
    group: "agentSecurity",
    labelKey: "settings.sectionAuditLogsLabel",
    descriptionKey: "settings.sectionAuditLogsDesc",
    keywords: ["audit", "logs", "security", "allowed", "denied", "mcp", "rest", "审计", "日志", "拦截"],
    Icon: DocumentTextIcon,
    render: () => createElement(AuditLogsSettings),
  },
  {
    id: "security",
    group: "agentSecurity",
    labelKey: "settings.sectionSecurityLabel",
    descriptionKey: "settings.sectionSecurityDesc",
    keywords: ["security", "sandbox", "artifact", "dual-origin", "same-site", "csp", "cookie", "安全", "沙箱", "隔离"],
    Icon: ShieldCheckIcon,
    render: () => createElement(SecuritySettings),
  },
  {
    id: "share-links",
    group: "agentSecurity",
    labelKey: "settings.sectionShareLinksLabel",
    descriptionKey: "settings.sectionShareLinksDesc",
    keywords: ["share", "links", "public", "readonly", "revoke", "expires", "分享", "链接", "公开", "吊销"],
    Icon: LinkMinimalistic2Icon,
    render: () => createElement(ShareLinksSettings),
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

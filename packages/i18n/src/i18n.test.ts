import { afterEach, describe, expect, it } from "bun:test";
import {
  enUS,
  ensureInkadeLocaleLoaded,
  getInkadeLocale,
  initInkadeI18n,
  setInkadeLocale,
  t,
  zhCN,
} from "./index.ts";
import { createInkadeI18nRuntime } from "./runtime.ts";

function flattenKeys(obj: object, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(obj) as [string, unknown][]) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      out.set(fullKey, value);
    } else if (value && typeof value === "object") {
      for (const [nestedKey, nestedVal] of flattenKeys(value, fullKey)) {
        out.set(nestedKey, nestedVal);
      }
    }
  }
  return out;
}

function extractPlaceholders(value: string): string[] {
  const matches = value.match(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g) ?? [];
  return [...new Set(matches.map((m) => m.replace(/^\{\{\s*|\s*\}\}$/g, "")))].sort();
}

describe("@inkade/i18n", () => {
  afterEach(() => {
    setInkadeLocale("zh-CN");
  });

  it("ensureInkadeLocaleLoaded applies an already-bundled locale on the eager runtime", async () => {
    await ensureInkadeLocaleLoaded("en-US");
    expect(getInkadeLocale()).toBe("en-US");
    expect(t("outline.rolloverBanner", { count: 2 })).toContain("2 unfinished");

    await ensureInkadeLocaleLoaded("zh-CN");
    expect(getInkadeLocale()).toBe("zh-CN");
  });

  it("keeps zh-CN and en-US keys and interpolation variables 100% symmetric", () => {
    const zh = flattenKeys(zhCN);
    const en = flattenKeys(enUS);

    expect([...zh.keys()].sort()).toEqual([...en.keys()].sort());

    for (const [key, zhVal] of zh.entries()) {
      const enVal = en.get(key);
      expect(zhVal.trim().length).toBeGreaterThan(0);
      expect(enVal?.trim().length ?? 0).toBeGreaterThan(0);
      expect(extractPlaceholders(zhVal)).toEqual(extractPlaceholders(enVal ?? ""));
    }
  });

  it("switches locales cleanly and interpolates variables", () => {
    initInkadeI18n("zh-CN");
    expect(getInkadeLocale()).toBe("zh-CN");
    expect(t("outline.rolloverBanner", { count: 3 })).toContain("3");

    setInkadeLocale("en-US");
    expect(getInkadeLocale()).toBe("en-US");
    expect(t("outline.rolloverBanner", { count: 3 })).toContain("3 unfinished");

    setInkadeLocale("zh-CN");
  });

  it("exposes unified Chinese navigation/settings terms and Wave 1-3 convergence keys symmetrically", () => {
    initInkadeI18n("zh-CN");
    expect(t("nav.inbox")).toBe("收件箱");
    expect(t("nav.dailyToday")).toBe("今日");
    expect(t("nav.library")).toBe("资料库");
    expect(t("nav.projects")).toBe("项目");
    expect(t("nav.tasks")).toBe("待办");
    expect(t("nav.newSpace")).toBe("新建空间");
    expect(t("nav.spaceActions")).toBe("空间操作");
    expect(t("dialogs.saveToInboxBtn")).toBe("存入收件箱");
    expect(t("dialogs.savedToInbox")).toBe("已保存到收件箱");
    expect(t("settings.sectionSpacesLabel")).toBe("空间管理");
    expect(t("settings.spacesTitle")).toBe("空间层级管理");
    expect(t("settings.rulesTitle")).toBe("目录作用域规则");
    expect(t("settings.noRules")).toBe("暂无目录作用域规则。");
    expect(t("sync.settingsEngineTitle")).toBe("离线同步状态");
    expect(t("settings.embConfigTitle")).toBe("语义向量与索引");
    expect(t("settings.shellFlushLabel")).toBe("经典平铺");
    expect(t("settings.shellInsetLabel")).toBe("悬浮纸卡");
    expect(t("settings.measure65ch")).toBe("专注窄栏 (672px)");
    expect(t("settings.measure72ch")).toBe("标准阅读 (768px)");
    expect(t("settings.measure88ch")).toBe("宽幅文档 (960px)");
    expect(t("settings.measureFull")).toBe("全宽画布");

    const upcomingKeys = [
      "inspector.tabOutline",
      "inspector.tabAnnotations",
      "inspector.tabRelations",
      "inspector.tabActivity",
      "document.discussionsTitle",
      "document.addDiscussionPlaceholder",
      "document.postDiscussionBtn",
      "document.convertToTask",
      "document.linkedTaskCreated",
      "document.linkedTasksCount",
      "document.linkedTasksTitle",
      "document.addLinkedTaskAction",
      "document.attachmentsPillAria",
      "document.attachmentsTrayTitle",
      "document.collapseProps",
      "document.addIconBtn",
      "document.addStatusBtn",
      "document.statusDraft",
      "document.statusActive",
      "document.statusEvergreen",
      "document.statusArchived",
      "document.clearStatus",
      "document.openInSidePeek",
      "document.orphanAnnotationsTitle",
      "spaceHub.tabDocuments",
      "spaceHub.tabTasks",
      "spaceHub.tabCollaboration",
      "spaceHub.overviewBtn",
      "spaceHub.overviewTitle",
      "spaceHub.statDocuments",
      "spaceHub.statOpenTasks",
      "spaceHub.statActiveThreads",
      "spaceHub.statOpenAnnotations",
      "spaceHub.pinnedDocsTitle",
      "spaceHub.emptyTasksTitle",
      "spaceHub.emptyTasksCta",
      "spaceHub.emptyCollabTitle",
      "spaceHub.emptyCollabDesc",
      "composer.attachAnyFile",
      "composer.dropFilesHint",
      "composer.attachmentTrayTitle",
      "composer.attachmentInsertInline",
      "composer.attachmentRemoveAria",
      "composer.importPdfStudyCta",
      "composer.createdCheckmark",
      "composer.uploadingAttachments",
      "settings.techDiagnosticsTitle",
      "settings.techDiagnosticsDesc",
      "settings.sandboxDetailsTitle",
      "settings.migrationDisclosureTitle",
      "settings.localOwnerFallbackName",
      "settings.sessionsRequireRelogin",
      "settings.includeReadOnlyAudit",
      "settings.tagColorLabel",
      "settings.tagColorAuto",
      "settings.tagSearchPlaceholder",
      "settings.tagShowAll",
      "settings.templatesGroupTitle",
      "settings.syncHealthySummary",
      "settings.syncPendingSummary",
      "settings.openImportDialogBtn",
      "settings.copyDiagnosticsBtn",
    ] as const;

    for (const locale of ["zh-CN", "en-US"] as const) {
      setInkadeLocale(locale);
      for (const key of upcomingKeys) {
        const value = t(key, { count: 3, time: "now" });
        expect(value.trim().length).toBeGreaterThan(0);
        expect(value).not.toBe(key);
      }
    }
    setInkadeLocale("zh-CN");
  });

  it("keeps exactly one Chinese term per concept (高亮 / 批注 / 待办 / 检查器 / 上下文包)", () => {
    initInkadeI18n("zh-CN");
    expect(t("library.surfaceHighlightsTab")).toBe("高亮");
    expect(t("library.highlightsCountLabel", { count: 3 })).toBe("3 条高亮");
    expect(t("sync.orphanedHighlightBadge")).toBe("游离高亮");
    expect(t("reader.marginaliaCount", { count: 2 })).toBe("批注 (2)");
    expect(t("inspector.title")).toBe("检查器");
    expect(t("inspector.closeAria")).toBe("关闭检查器");
    expect(t("connect.statPacks")).toBe("上下文包");
    expect(t("connect.statTokens")).toBe("活跃令牌");
    expect(t("tasks.groupAddTask")).toBe("添加待办");
    expect(t("tasks.boardAddTrigger")).toBe("添加待办");
    expect(t("settings.allSpacesWildcard")).toBe("全部空间");
    expect(t("command.goSettingsLabel")).toBe("打开设置");
    expect(t("scope.allWorkspaceSpaces")).toBe("全部工作区空间");
    setInkadeLocale("zh-CN");
  });

  it("exposes the Wave 0 unified error/404 copy and Wave 1-4 convergence keys symmetrically", () => {
    // Each entry doubles as the reference that keeps a staged key alive for `check:i18n`.
    const expected = {
      "tasks.loadFailedTitle": ["无法加载待办", "Unable to load tasks"],
      "tasks.loadFailedDesc": [
        "请检查访问范围或网络连接后重试。",
        "Check your access scope or network connection and try again.",
      ],
      "tasks.boardUpcomingCombined": ["明天及以后", "Tomorrow & later"],
      "tasks.scheduleMoreOptions": ["更多排期选项", "More options"],
      "tasks.priorityUrgent": ["紧急", "Urgent"],
      "tasks.priorityHigh": ["高", "High"],
      "tasks.priorityMedium": ["中", "Medium"],
      "tasks.priorityLow": ["低", "Low"],
      "trash.loadFailedTitle": ["无法加载废纸篓", "Unable to load trash"],
      "trash.loadFailedDesc": [
        "请检查访问范围或网络连接后重试。",
        "Check your access scope or network connection and try again.",
      ],
      "trash.retentionHint": [
        "废纸篓中的内容会一直保留，直到你恢复或永久删除。",
        "Trash keeps everything until you restore an item or delete it permanently.",
      ],
      "library.loadFailedTitle": ["无法加载资料库", "Unable to load library"],
      "library.loadFailedDesc": [
        "请检查访问范围或网络连接后重试。",
        "Check your access scope or network connection and try again.",
      ],
      "library.boardGroupBySpace": ["按空间分组", "Group by Space"],
      "library.boardEmptySwitchToSpace": [
        "当前分组下无文档，切换为按空间分组",
        "No documents under this grouping — switch to Space",
      ],
      "spaceHub.loadFailedTitle": ["无法加载空间内容", "Unable to load space"],
      "spaceHub.loadFailedDesc": [
        "请检查访问范围或网络连接后重试。",
        "Check your access scope or network connection and try again.",
      ],
      "spaceHub.notFoundTitle": ["未找到该空间", "Space not found"],
      "spaceHub.notFoundDesc": [
        "该空间可能已归档或删除，也可能超出你的访问范围。",
        "This Space may have been archived or deleted, or it is outside your access scope.",
      ],
      "spaceHub.backToLibrary": ["返回资料库", "Back to Library"],
      "document.notFoundTitle": ["未找到该文档", "Document not found"],
      "document.notFoundDesc": [
        "它可能已被删除、移入废纸篓，或已超出你的访问范围。",
        "It may have been deleted, moved to Trash, or moved outside your access scope.",
      ],
      "document.backToLibrary": ["返回资料库", "Back to Library"],
      "document.headerMenuViewGroup": ["查看", "View"],
      "document.headerMenuEditGroup": ["编辑", "Edit"],
      "document.headerMenuFileGroup": ["文件", "File"],
      "command.openPreferencesLabel": ["打开个人偏好", "Open Preferences"],
      "command.openPreferencesDesc": [
        "外观、语言与个人默认项",
        "Appearance, language, and personal defaults",
      ],
      "command.switchLanguageLabel": ["切换界面语言", "Switch Language"],
      "command.switchLanguageDesc": [
        "在中文与英文之间切换",
        "Toggle the interface between Chinese and English",
      ],
      "inspector.tabAnnotationsShort": ["批注", "Notes"],
      "inspector.tabActivityShort": ["动态", "Activity"],
      "graph.legendSpacesTitle": ["空间配色", "Spaces"],
      "graph.pageTitle": ["知识图谱", "Knowledge Graph"],
      "graph.statsSummary": ["{{nodes}} 个节点 · {{edges}} 条关联", "{{nodes}} nodes · {{edges}} connections"],
      "graph.scopeBanner": [
        "当前展示最近 {{days}} 天内的前 {{limit}} 个核心关联节点，共 {{total}} 个。",
        "Showing the {{limit}} most-connected nodes from the last {{days}} days, out of {{total}}.",
      ],
      "graph.scopeBannerFiltered": [
        "当前聚焦「{{space}}」：展示最近 {{days}} 天内的前 {{limit}} 个核心关联节点，共 {{total}} 个。",
        "Focused on \"{{space}}\": showing the {{limit}} most-connected nodes from the last {{days}} days, out of {{total}}.",
      ],
      "graph.scopeExpandedNotice": [
        "已展开全库：{{total}} 个节点、{{edges}} 条关联。",
        "Whole vault expanded: {{total}} nodes, {{edges}} links.",
      ],
      "graph.scopeHiddenHint": [
        "已收起较早或较边缘的 {{hidden}} 个节点。",
        "{{hidden}} older or marginal nodes are hidden.",
      ],
      "library.openObjectViewTypeBadge": ["类型：{{type}}", "Type: {{type}}"],
      "library.openObjectViewBackToAll": ["返回全部文档", "Back to all documents"],
      "library.openObjectViewCount": ["{{count}} 条记录", "{{count}} items"],
      "library.openObjectViewEmptyTitle": ["当前视图暂无匹配记录", "No matching items in this view"],
      "library.openObjectViewEmptyDesc": [
        "视图「{{name}}」（{{type}}）当前没有符合筛选条件的记录。",
        "View \"{{name}}\" ({{type}}) has no items matching its filters.",
      ],
      "library.openObjectViewOfflineUnavailable": [
        "离线状态下暂无法加载该自定义视图。",
        "This custom view is unavailable while offline.",
      ],
      "library.openObjectViewLoadFailedTitle": ["无法加载自定义视图", "Unable to load custom view"],
      "library.openObjectViewLoadFailedDesc": [
        "请检查访问范围或网络连接后重试。",
        "Check your access scope or network connection and try again.",
      ],
      "composer.collapseModal": ["收起弹窗", "Collapse"],
      "composer.expandModal": ["扩大弹窗", "Expand"],
    } as const;

    const keys = Object.keys(expected) as (keyof typeof expected)[];

    initInkadeI18n("zh-CN");
    for (const key of keys) {
      expect(t(key)).toBe(expected[key][0]);
    }
    expect(t("graph.statsSummary", { nodes: 5, edges: 3 })).toBe("5 个节点 · 3 条关联");
    expect(t("graph.statsSummary", { nodes: 5, edges: 3 })).not.toContain("篇文档");

    setInkadeLocale("en-US");
    for (const key of keys) {
      expect(t(key)).toBe(expected[key][1]);
    }
    expect(t("graph.statsSummary", { nodes: 5, edges: 3 })).toBe("5 nodes · 3 connections");
    expect(t("graph.statsSummary", { nodes: 5, edges: 3 })).not.toContain("notes");

    setInkadeLocale("zh-CN");
  });

  it("exposes release-blocker recovery and quarantine keys symmetrically", () => {
    // Value-parity coverage only: production code is the sole reference source for `check:i18n`.
    const expected = {
      "sync.identitySwitchBlockedTitle": [
        "切换账号已拦截：检测到未同步的本地数据",
        "Account switch blocked: unsynced local data detected",
      ],
      "sync.identitySwitchBlockedDesc": [
        "当前账号仍有未同步的草稿或待推送变更。请先同步、导出逃生包，或明确放弃后再切换账号，避免新账号读取或误发旧账号的数据。",
        "This account still has unsynced drafts or pending changes. Sync, export an escape bundle, or explicitly discard them before switching accounts so the new account cannot read or replay the previous account's data.",
      ],
      "sync.identitySwitchBlockedCancel": [
        "取消切换并保留当前账号数据",
        "Cancel switch and keep current account data",
      ],
      "sync.identitySwitchQuarantineTitle": [
        "旧账号未同步草稿已隔离封存",
        "Previous account's unsynced drafts were quarantined",
      ],
      "sync.identitySwitchQuarantineDesc": [
        "这些草稿按原账号身份隔离保存，新账号无法读取或重放；重新登录原账号后可导出或继续同步。",
        "These drafts are stored under the previous account's identity — the new account cannot read or replay them. Sign back in as the previous account to export or resume syncing.",
      ],
      "sync.identitySwitchQuarantineFailed": [
        "无法隔离旧账号的本地草稿，已中止切换账号；本机数据未被删除。",
        "Could not quarantine the previous account's local drafts; account switch was aborted and nothing was deleted.",
      ],
      "sync.authRevokedExportHint": [
        "被吊销前尚未同步的本地编辑会先打包进逃生包；请下载并妥善保存后再切换账号。",
        "Local edits that were not synced before revocation are packaged into the escape bundle first. Download and keep it before switching accounts.",
      ],
      "sync.authRevokedExportAction": [
        "导出逃生包并保留未同步内容",
        "Export escape bundle and keep unsynced work",
      ],
      "sync.authRevokedExportFailed": [
        "逃生包导出失败，未同步内容仍保留在本机，请重试。",
        "Escape bundle export failed — unsynced work is still preserved locally; try again.",
      ],
      "sync.protocolMismatchTitle": [
        "同步协议版本不兼容",
        "Sync protocol version mismatch",
      ],
      "sync.protocolMismatchDesc": [
        "本地待同步更改已原样保留，未被删除或转为死信。请先导出逃生包，再更新客户端或服务端后重试。",
        "Pending local changes are preserved intact — nothing was deleted or turned into dead letters. Export an escape bundle first, then update the client or server and retry.",
      ],
      "sync.protocolMismatchWorkspaceSchemaDesc": [
        "服务端工作区结构版本与当前客户端不兼容。请刷新或更新客户端后重试；本地待同步队列不会被清空。",
        "The server workspace schema version is incompatible with this client. Refresh or update the client and retry; your pending local queue will not be cleared.",
      ],
      "sync.protocolMismatchRetryAction": [
        "重新检查协议兼容性",
        "Re-check protocol compatibility",
      ],
      "sync.protocolMismatchExportAction": ["导出逃生包", "Export escape bundle"],
      "mobile.editor.initTimeoutTitle": [
        "编辑器初始化超时",
        "Editor initialization timed out",
      ],
      "mobile.editor.initTimeoutDesc": [
        "移动端编辑器未能在 10 秒内准备就绪，请检查网络连接后重试。",
        "The mobile editor did not finish preparing within 10 seconds. Check your connection and try again.",
      ],
      "mobile.editor.initFailedTitle": [
        "编辑器初始化失败",
        "Editor failed to initialize",
      ],
      "mobile.editor.initFailedDesc": [
        "编辑器未能启动。你的本地草稿已保留，可重试加载或返回后重新打开。",
        "The editor could not start. Your local draft is preserved — retry loading or go back and reopen.",
      ],
      "mobile.editor.retryLoad": ["重试加载", "Retry loading"],
      "mobile.editor.errorBoundaryTitle": [
        "编辑器画布发生异常",
        "Editor canvas crashed",
      ],
      "mobile.editor.errorBoundaryDesc": [
        "编辑器画布已停止响应。你的本地草稿已保留，可重新加载编辑器。",
        "The editor canvas stopped responding. Your local draft is preserved — reload the editor.",
      ],
      "mobile.editor.reloadEditor": ["重新加载编辑器", "Reload editor"],
      "mobile.connect.reauthButton": ["重新登录", "Sign in again"],
      "mobile.common.readOnlyClipHint": [
        "剪藏文档仅支持阅读、高亮与批注，无法直接改写正文。",
        "Clipped articles keep body editing read-only. Highlights and notes stay available.",
      ],
      "mobile.inbox.briefingRetry": ["重新生成", "Retry briefing"],
      "mobile.threads.canceledToast": ["已停止", "Stopped"],
      "mobile.projects.milestoneDeleteTitle": ["删除这条里程碑？", "Delete this milestone?"],
      "mobile.library.savedViewReadOnlyNotice": [
        "保存视图支持客户端只读展示。",
        "Saved views are read-only here.",
      ],
      "mobile.pdf.openExternal": ["在外部应用中打开", "Open externally"],
      "mobile.offline.quotaExceededTitle": ["本地存储空间已满", "Local storage is full"],
    } as const;

    const keys = Object.keys(expected) as (keyof typeof expected)[];

    initInkadeI18n("zh-CN");
    for (const key of keys) {
      expect(t(key)).toBe(expected[key][0]);
    }
    expect(t("graph.statsSummary", { nodes: 5, edges: 3 })).toBe("5 个节点 · 3 条关联");
    expect(t("graph.statsSummary", { nodes: 5, edges: 3 })).not.toContain("篇文档");

    setInkadeLocale("en-US");
    for (const key of keys) {
      expect(t(key)).toBe(expected[key][1]);
    }
    expect(t("graph.statsSummary", { nodes: 5, edges: 3 })).toBe("5 nodes · 3 connections");
    expect(t("graph.statsSummary", { nodes: 5, edges: 3 })).not.toContain("notes");

    setInkadeLocale("zh-CN");
  });

  it("describes workspace ZIP export scope truthfully and points full disaster recovery to SQLite backups", () => {
    const scopedKeys = [
      "nav.exportZipSuccess",
      "nav.exportZipSuccessDetail",
      "settings.exportZipSuccessBanner",
      "settings.exportZipRowTitle",
      "settings.exportZipRowDesc",
    ] as const;

    for (const locale of ["zh-CN", "en-US"] as const) {
      setInkadeLocale(locale);
      for (const key of scopedKeys) {
        const value = t(key);
        expect(value).not.toMatch(/完整备份|complete backup|全库/i);
      }
      for (const key of [
        "nav.exportZipSuccessDetail",
        "settings.exportZipSuccessBanner",
        "settings.exportZipRowDesc",
      ] as const) {
        expect(t(key)).toContain("SQLite");
      }
    }
    setInkadeLocale("zh-CN");
  });

  it("lazy runtime notifies listeners once when initial matching locale bundle finishes loading, and skips redundant notify when already bundled", async () => {
    const runtime = createInkadeI18nRuntime(
      { "zh-CN": { translation: zhCN } },
      {
        loadLocaleBundle: async (locale, instance) => {
          await Promise.resolve();
          if (locale === "en-US") {
            instance.addResourceBundle("en-US", "translation", enUS, true, true);
          }
        },
      },
    );
    // Simulate initial language matching target ("en-US") before the lazy en-US bundle is registered.
    await runtime.i18n.changeLanguage("en-US");
    expect(runtime.i18n.hasResourceBundle("en-US", "translation")).toBe(false);

    let notifications = 0;
    const onChanged = () => {
      notifications += 1;
    };
    runtime.i18n.on("languageChanged", onChanged);
    try {
      await runtime.ensureInkadeLocaleLoaded("en-US");
      expect(runtime.i18n.hasResourceBundle("en-US", "translation")).toBe(true);
      expect(notifications).toBe(1);

      // Subsequent switch to the same already-loaded locale must not emit a redundant notification.
      await runtime.ensureInkadeLocaleLoaded("en-US");
      expect(notifications).toBe(1);
    } finally {
      runtime.i18n.off("languageChanged", onChanged);
    }
  });

  it("exposes Lane 2+3A validation.maxLength and sync.settingsDeadLetterTrashRestoreHint symmetrically", () => {
    setInkadeLocale("zh-CN");
    expect(t("validation.maxLength", { max: 300 })).toContain("300");
    expect(t("sync.settingsDeadLetterTrashRestoreHint")).not.toBe(
      "sync.settingsDeadLetterTrashRestoreHint",
    );
    setInkadeLocale("en-US");
    expect(t("validation.maxLength", { max: 300 })).toContain("300");
    expect(t("sync.settingsDeadLetterTrashRestoreHint").toLowerCase()).toContain("trash");
    setInkadeLocale("zh-CN");
  });
});

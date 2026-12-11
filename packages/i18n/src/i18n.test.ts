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
    expect(t("nav.library")).toBe("知识库");
    expect(t("nav.threads")).toBe("AI 线程");
    expect(t("nav.tasks")).toBe("待办");
    expect(t("nav.newSpace")).toBe("新建空间");
    expect(t("nav.spaceActions")).toBe("空间操作");
    expect(t("dialogs.saveToInbox")).toBe("保存到收件箱");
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
      "document.attachmentsPillAria",
      "document.attachmentsTrayTitle",
      "document.showMoreProps",
      "document.collapseProps",
      "document.addIconBtn",
      "document.addStatusBtn",
      "document.statusDraft",
      "document.statusActive",
      "document.statusEvergreen",
      "document.statusArchived",
      "document.clearStatus",
      "document.relatedNotesHint",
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
});

import type {
  DatasetDailySpec,
  DatasetLocale,
  DatasetOutlineSpec,
  DatasetProjectSpec,
  DatasetTaskSpec,
} from "../types.ts";
import { pick } from "./util.ts";

export interface RichWorkPart {
  readonly projects: readonly DatasetProjectSpec[];
  readonly tasks: readonly DatasetTaskSpec[];
  readonly outlines: readonly DatasetOutlineSpec[];
  readonly dailyEntries: readonly DatasetDailySpec[];
}

function projects(locale: DatasetLocale): readonly DatasetProjectSpec[] {
  return [
    {
      key: "launch", spaceKey: "release", slug: "inkade-v1-launch", keyPrefix: "INKL",
      name: pick(locale, "Inkade v1.0 Launch", "Inkade v1.0 发布工程"),
      summary: pick(locale, "Ship the first public self-hosted release: release notes, Docker image, sandbox walkthrough and community launch.", "交付首个公开自托管版本：发布说明、Docker 镜像、沙盒演示与社区发布。"),
      icon: "Rocket", color: "blue", status: "in_progress", startDayOffset: -14, targetDayOffset: 21,
      descriptionDocKey: "launchPlan", properties: { budget: 128000, teamSize: 6, risk: "medium" }, sortOrder: 10,
      milestones: [
        { key: "launch-freeze", name: pick(locale, "Scope & Security Freeze", "范围与安全冻结"), description: pick(locale, "All read surfaces enforce token scope", "所有读路径强制作用域"), targetDayOffset: -3, sortOrder: 10, completed: true },
        { key: "launch-rc", name: pick(locale, "Release Candidate", "候选发布版本"), description: pick(locale, "Docs, image digest and smoke test green", "文档、镜像摘要与冒烟测试通过"), targetDayOffset: 7, sortOrder: 20 },
        { key: "launch-community", name: pick(locale, "Launch & Community", "发布与社区"), description: pick(locale, "Announcement, HN post, walkthrough clip", "公告、HN 帖子与演示视频"), targetDayOffset: 14, sortOrder: 30 },
      ],
    },
    {
      key: "design", spaceKey: "design", slug: "design-system-2", keyPrefix: "DSGN",
      name: pick(locale, "Design System 2.0 Refresh", "设计系统 2.0 焕新"),
      summary: pick(locale, "Token audit, 10-skin contrast sweep, motion QA and component accessibility hardening.", "令牌审计、10 套皮肤对比度扫描、动效 QA 与组件无障碍加固。"),
      icon: "Layers", color: "rose", status: "in_progress", startDayOffset: -7, targetDayOffset: 30,
      descriptionDocKey: "calmUi", properties: { budget: 22000, teamSize: 3, risk: "low" }, sortOrder: 20,
      milestones: [
        { key: "design-tokens", name: pick(locale, "Token Audit", "令牌审计"), description: pick(locale, "L1/L2 token layers documented", "L1/L2 令牌分层完成"), targetDayOffset: -1, sortOrder: 10, completed: true },
        { key: "design-skin", name: pick(locale, "Skin Matrix & Contrast", "皮肤矩阵与对比度"), description: pick(locale, "All 10 skins pass WCAG AA", "10 套皮肤通过 WCAG AA"), targetDayOffset: 10, sortOrder: 20 },
        { key: "design-motion", name: pick(locale, "Motion QA", "动效 QA"), description: pick(locale, "Reduced-motion and duration tokens verified", "减少动效与时长令牌校验"), targetDayOffset: 20, sortOrder: 30 },
      ],
    },
    {
      key: "mobile", spaceKey: "mobile", slug: "mobile-v2-3", keyPrefix: "MOB",
      name: pick(locale, "Mobile v2.3 Offline Sync", "移动端 v2.3 离线同步"),
      summary: pick(locale, "Android/iOS outbox replay, offline shell cold start and Sync V3 conflict UX.", "Android/iOS outbox 重放、离线壳冷启动与 Sync V3 冲突体验。"),
      icon: "Cpu", color: "purple", status: "planned", startDayOffset: 3, targetDayOffset: 45,
      descriptionDocKey: "mobileArch", properties: { budget: 48000, teamSize: 4, risk: "high" }, sortOrder: 30,
      milestones: [
        { key: "mobile-spike", name: pick(locale, "Sync Engine Spike", "同步引擎验证"), description: pick(locale, "Outbox replay proof of concept", "outbox 重放概念验证"), targetDayOffset: 12, sortOrder: 10 },
        { key: "mobile-beta", name: pick(locale, "Offline Shell Beta", "离线壳测试版"), description: pick(locale, "Bundled editor host cold start < 1s", "捆绑编辑器冷启动 < 1s"), targetDayOffset: 28, sortOrder: 20 },
        { key: "mobile-store", name: pick(locale, "Store Release Candidate", "商店候选发布版本"), description: pick(locale, "Android + iOS QA matrix green", "Android + iOS QA 矩阵全绿"), targetDayOffset: 40, sortOrder: 30 },
      ],
    },
    {
      key: "legacy", spaceKey: "projects", slug: "legacy-clipper-mvp", keyPrefix: "CLIP",
      name: pick(locale, "Legacy Clipper MVP (Archived)", "旧版剪藏 MVP（已归档）"),
      summary: pick(locale, "Superseded web clipper prototype kept for historical reference.", "已被替代的网页剪藏原型，保留作历史参考。"),
      icon: "Archive", color: "slate", status: "completed", startDayOffset: -90, targetDayOffset: -30,
      properties: { budget: 9000, teamSize: 2, risk: "low" }, sortOrder: 90, milestones: [], archived: true,
    },
  ];
}

function tasks(locale: DatasetLocale): readonly DatasetTaskSpec[] {
  const zh = locale === "zh-CN";
  const task = (
    key: string,
    spaceKey: string,
    titleEn: string,
    titleZh: string,
    extra: Partial<DatasetTaskSpec> & { readonly status: DatasetTaskSpec["status"]; readonly priority: DatasetTaskSpec["priority"]; readonly tags: readonly string[] },
  ): DatasetTaskSpec => ({ key, spaceKey, title: pick(locale, titleEn, titleZh), ...extra });
  const p = (impact: "high" | "medium" | "low", effort: number, extra: Record<string, unknown> = {}) => ({ impact, effort, blocked: false, ...extra });
  return [
    task("launchEpic", "release", "Launch readiness epic", "发布就绪总任务", { projectKey: "launch", status: "in_progress", priority: "p1", tags: ["epic", "launch"], estimate: 40, properties: p("high", 40) }),
    task("freezeContracts", "release", "Freeze v1.0 REST & MCP contracts", "冻结 v1.0 REST 与 MCP 契约", { projectKey: "launch", milestoneKey: "launch-freeze", status: "done", priority: "p1", scheduledDayOffset: -8, scheduledSlot: "morning", scheduledStartMin: 540, durationMin: 120, dueDayOffset: -8, tags: ["release", "api", "security"], estimate: 6, properties: p("high", 6) }),
    task("scopeAudit", "release", "Audit scope pushdown across all 6 read surfaces", "审计 6 条读路径的 scope 下推", { projectKey: "launch", milestoneKey: "launch-freeze", parentKey: "launchEpic", status: "done", priority: "p1", scheduledDayOffset: -5, durationMin: 90, dueDayOffset: -5, tags: ["security", "audit"], estimate: 8, properties: p("high", 8), assignSelf: true }),
    task("releaseNotesTask", "release", "Publish v1.0.0 release notes & migration guide", "发布 v1.0.0 发布说明与迁移指南", { projectKey: "launch", milestoneKey: "launch-rc", parentKey: "launchEpic", status: "in_progress", priority: "p1", scheduledDayOffset: 0, scheduledSlot: "morning", scheduledStartMin: 570, durationMin: 90, dueDayOffset: 1, tags: ["release", "docs"], estimate: 4, properties: p("high", 4), reminders: [{ minutesFromNow: 120, channel: "in_app" }], focusSessions: [{ mode: "deep_work", plannedMinutes: 60, actualSeconds: 3600, completed: true, note: zh ? "完成发布说明最终润色。" : "Final pass on release notes." }] }),
    task("recordWalkthrough", "release", "Record 90-second sandbox walkthrough", "录制 90 秒沙盒演示", { projectKey: "launch", parentKey: "launchEpic", status: "todo", priority: "p2", scheduledDayOffset: 0, scheduledSlot: "afternoon", scheduledStartMin: 840, durationMin: 45, tags: ["release", "video", "docs"], estimate: 2, properties: p("medium", 2) }),
    task("announcement", "release", "Draft launch announcement blog post", "撰写发布公告博客", { projectKey: "launch", parentKey: "launchEpic", status: "todo", priority: "p2", scheduledDayOffset: 2, scheduledSlot: "morning", dueDayOffset: 3, tags: ["launch", "marketing", "writing"], estimate: 3, properties: p("high", 3) }),
    task("hnChecklist", "release", "Prepare Hacker News launch checklist", "准备 Hacker News 发布清单", { projectKey: "launch", parentKey: "launchEpic", status: "todo", priority: "p2", scheduledDayOffset: 4, tags: ["launch", "community"], estimate: 2, properties: p("medium", 2) }),
    task("syncStress", "release", "Stress test Sync V3 push under 200 concurrent clients", "压测 200 并发客户端的 Sync V3 推送", { projectKey: "launch", status: "in_progress", priority: "p1", scheduledDayOffset: 0, scheduledSlot: "afternoon", scheduledStartMin: 900, durationMin: 120, tags: ["perf", "sync", "release"], estimate: 8, properties: p("high", 8, { blocked: true, customer: "internal platform" }) }),
    task("dockerSmoke", "release", "Verify Docker compose one-command self-host", "验证 Docker Compose 一键自托管", { projectKey: "launch", status: "todo", priority: "p1", scheduledDayOffset: 1, tags: ["release", "docker", "docs"], estimate: 3, properties: p("high", 3) }),
    task("rotateTokens", "release", "Rotate demo API tokens & revoke stale scopes", "轮换演示 API 令牌并吊销旧作用域", { projectKey: "launch", status: "backlog", priority: "p3", tags: ["security", "tokens"], estimate: 1, properties: p("low", 1) }),
    task("metricsDash", "release", "Post-launch metrics dashboard", "发布后指标看板", { projectKey: "launch", status: "backlog", priority: "p3", scheduledDayOffset: 10, tags: ["analytics", "launch"], estimate: 4, properties: p("medium", 4) }),
    task("clipperFix", "release", "Fix clipper content script shadow DOM regression", "修复剪藏内容脚本 Shadow DOM 回归", { projectKey: "launch", status: "in_progress", priority: "p1", scheduledDayOffset: -1, scheduledSlot: "morning", dueDayOffset: -1, tags: ["clipper", "bug", "p1"], estimate: 3, properties: p("high", 3, { customer: "power users" }), reminders: [{ minutesFromNow: -180, channel: "push" }], focusSessions: [{ mode: "stopwatch", actualSeconds: 300, completed: false, note: zh ? "被部署检查打断。" : "Interrupted by deploy check." }] }),
    task("reviewCopy", "release", "Review launch homepage copy", "审阅发布首页文案", { projectKey: "launch", status: "in_review", priority: "p2", scheduledDayOffset: 0, scheduledSlot: "evening", durationMin: 30, tags: ["launch", "writing", "review"], estimate: 1, properties: p("medium", 1) }),
    task("demoSeed", "release", "Create demo workspace seed bundle", "创建演示工作区数据包", { projectKey: "launch", status: "todo", priority: "p3", scheduledDayOffset: 1, scheduledSlot: "afternoon", durationMin: 60, tags: ["release", "demo"], estimate: 2, properties: p("low", 2) }),
    task("standupNotes", "release", "Daily release standup notes", "每日发布站会记录", { projectKey: "launch", status: "todo", priority: "p2", scheduledDayOffset: 0, scheduledSlot: "morning", scheduledStartMin: 570, durationMin: 15, recurrenceRule: "weekdays", recurrenceMode: "schedule", tags: ["release", "ritual"], estimate: 1, properties: p("low", 1) }),
    task("launchRota", "release", "Launch week monitoring rota", "发布周监控轮值", { projectKey: "launch", status: "todo", priority: "p2", scheduledDayOffset: 7, scheduledEndDayOffset: 13, durationMin: 60, tags: ["launch", "ops"], estimate: 5, properties: p("medium", 5) }),
    task("trashTask", "release", "Old launch date poll", "旧发布时间投票", { projectKey: "launch", status: "backlog", priority: "p4", tags: ["legacy"], estimate: 1, properties: p("low", 1), trashed: true }),
    task("designTokens", "design", "Define L2 semantic surface tokens", "定义 L2 语义表面令牌", { projectKey: "design", milestoneKey: "design-tokens", status: "done", priority: "p1", scheduledDayOffset: -4, tags: ["design", "tokens"], estimate: 4, properties: p("high", 4) }),
    task("skinAudit", "design", "Audit all 10 skins against WCAG AA contrast", "审计 10 套皮肤对 WCAG AA 的对比度", { projectKey: "design", milestoneKey: "design-skin", status: "in_progress", priority: "p1", scheduledDayOffset: 0, scheduledSlot: "morning", scheduledStartMin: 600, durationMin: 120, tags: ["design", "a11y", "audit"], estimate: 6, properties: p("high", 6) }),
    task("palettePolish", "design", "Polish command palette empty states", "打磨命令面板空状态", { projectKey: "design", status: "todo", priority: "p2", scheduledDayOffset: 2, tags: ["design", "ux", "polish"], estimate: 3, properties: p("medium", 3) }),
    task("iconNotes", "design", "Update icon pack migration notes", "更新图标包迁移说明", { projectKey: "design", status: "backlog", priority: "p3", scheduledDayOffset: 8, tags: ["design", "icons", "docs"], estimate: 2, properties: p("low", 2) }),
    task("tokenSnapshots", "design", "Design token regression snapshot tests", "设计令牌回归快照测试", { projectKey: "design", status: "todo", priority: "p2", scheduledDayOffset: 3, scheduledSlot: "afternoon", recurrenceRule: "weekly", tags: ["design", "testing"], estimate: 4, properties: p("medium", 4) }),
    task("outboxReplay", "mobile", "Prototype optimistic outbox replay on Android", "在 Android 原型化乐观 outbox 重放", { projectKey: "mobile", status: "in_progress", priority: "p1", scheduledDayOffset: 0, durationMin: 120, tags: ["mobile", "sync", "offline"], estimate: 8, properties: p("high", 8) }),
    task("keyboardFlicker", "mobile", "Fix keyboard inset flicker on Android 15", "修复 Android 15 键盘 inset 闪烁", { projectKey: "mobile", status: "todo", priority: "p1", scheduledDayOffset: 1, tags: ["mobile", "bug", "android"], estimate: 3, properties: p("high", 3, { blocked: true }) }),
    task("offlineShell", "mobile", "Test offline shell WebView cold start", "测试离线壳 WebView 冷启动", { projectKey: "mobile", status: "backlog", priority: "p2", scheduledDayOffset: 6, tags: ["mobile", "offline", "qa"], estimate: 4, properties: p("medium", 4) }),
    task("conflictUx", "mobile", "Write mobile reconnect conflict UX spec", "编写移动端重连冲突体验规范", { projectKey: "mobile", status: "todo", priority: "p2", scheduledDayOffset: 5, tags: ["mobile", "ux", "spec"], estimate: 3, properties: p("medium", 3) }),
    task("iosEntitlement", "mobile", "iOS share extension entitlement check", "iOS 分享扩展 entitlement 检查", { projectKey: "mobile", status: "backlog", priority: "p3", scheduledDayOffset: 7, tags: ["mobile", "ios", "qa"], estimate: 2, properties: p("low", 2) }),
    task("mobileQaSweep", "mobile", "Weekly mobile QA sweep", "每周移动端 QA 巡检", { projectKey: "mobile", status: "todo", priority: "p2", scheduledDayOffset: 3, scheduledSlot: "afternoon", durationMin: 60, recurrenceRule: "weekly", tags: ["mobile", "qa", "ritual"], estimate: 1, properties: p("medium", 1) }),
    task("androidSoak", "mobile", "Android release soak test", "Android 发布浸泡测试", { projectKey: "mobile", status: "todo", priority: "p2", scheduledDayOffset: 10, scheduledEndDayOffset: 12, durationMin: 60, tags: ["mobile", "qa", "release"], estimate: 6, properties: p("medium", 6) }),
    task("triageClips", "inbox", "Triage 12 unread web clips", "整理 12 条未读网页剪藏", { status: "todo", priority: "p2", scheduledDayOffset: 0, scheduledSlot: "evening", scheduledStartMin: 1140, durationMin: 25, tags: ["inbox", "triage", "reading"], estimate: 1, properties: p("medium", 1) }),
    task("rssDigest", "projects", "Summarize RSS feed highlights into weekly digest", "把 RSS 高亮整理成每周摘要", { status: "todo", priority: "p2", scheduledDayOffset: 1, tags: ["rss", "writing", "digest"], estimate: 2, properties: p("medium", 2) }),
    task("contextExperimentTask", "research", "Experiment: context pack token budget tags", "实验：上下文包 token 预算标签", { status: "todo", priority: "p2", scheduledDayOffset: 2, tags: ["agents", "context"], estimate: 2, properties: p("medium", 2) }),
    task("legacyDexie", "projects", "Canceled: migrate legacy Dexie cache", "已取消：迁移旧 Dexie 缓存", { status: "canceled", priority: "p3", tags: ["legacy", "canceled"], estimate: 8, properties: p("low", 8, { blocked: true }) }),
    task("seedDone", "projects", "Completed: seed demo data across all surfaces", "已完成：为所有界面填充演示数据", { status: "done", priority: "p2", scheduledDayOffset: -1, tags: ["demo", "data"], estimate: 2, properties: p("medium", 2) }),
    task("focusTask", "research", "Deep work: draft Context Pack Playbook", "深度工作：撰写上下文包实战指南", { status: "in_progress", priority: "p2", scheduledDayOffset: 0, scheduledSlot: "morning", durationMin: 90, tags: ["context", "writing"], estimate: 3, properties: p("high", 3), reminders: [{ minutesFromNow: 1440, channel: "in_app" }], focusSessions: [{ mode: "pomodoro", plannedMinutes: 25, actualSeconds: 1500, completed: true, note: zh ? "梳理指南章节结构。" : "Outlined the playbook sections." }] }),
  ];
}

function outlines(locale: DatasetLocale): readonly DatasetOutlineSpec[] {
  return [
    {
      docKey: "weeklyReview",
      nodes: [
        { key: "h1", contentMarkdown: pick(locale, "Completed This Week", "本周完成") },
        { key: "i1", parentKey: "h1", contentMarkdown: pick(locale, "Froze REST & MCP contracts", "冻结 REST 与 MCP 契约"), checked: true, noteMarkdown: pick(locale, "OpenAPI snapshot archived in Release space.", "OpenAPI 快照已归档到发布空间。"), embedTaskKey: "scopeAudit" },
        { key: "i2", parentKey: "h1", contentMarkdown: pick(locale, "Audited scope pushdown across 6 read surfaces", "审计 6 条读路径的 scope 下推"), checked: true, noteMarkdown: pick(locale, "REST / MCP / events / sync pull / FTS5 / RAG.", "覆盖 REST / MCP / events / sync pull / FTS5 / RAG。") },
        { key: "i3", parentKey: "h1", contentMarkdown: pick(locale, "Shipped tactile preview for 10 skins", "发布 10 套皮肤的触感预览"), checked: true },
        { key: "h2", contentMarkdown: pick(locale, "In Progress", "进行中"), collapsed: true },
        { key: "i4", parentKey: "h2", contentMarkdown: pick(locale, "Publish v1.0.0 release notes and migration guide", "发布 v1.0.0 发布说明与迁移指南"), checked: false, noteMarkdown: pick(locale, "Waiting on accessibility audit findings.", "等待无障碍审计结论。"), embedTaskKey: "releaseNotesTask" },
        { key: "i5", parentKey: "h2", contentMarkdown: pick(locale, "Stress test Sync V3 at 200 concurrent clients", "压测 Sync V3 200 并发客户端"), checked: false, noteMarkdown: pick(locale, "Blocked on connection pool metrics.", "阻塞：需要连接池指标。"), embedTaskKey: "syncStress" },
        { key: "i6", parentKey: "i5", contentMarkdown: pick(locale, "Confirm outbox replay is idempotent", "确认 outbox 重放幂等"), checked: false },
        { key: "h3", contentMarkdown: pick(locale, "Risks & Blockers", "风险与阻塞") },
        { key: "i7", parentKey: "h3", contentMarkdown: pick(locale, "Clipper shadow DOM style regression on dark sites", "剪藏在暗色站点出现 Shadow DOM 样式回归"), checked: false, noteMarkdown: pick(locale, "See known issues in release notes.", "参见发布说明中的已知问题。") },
      ],
    },
    {
      docKey: "launchChecklist",
      nodes: [
        { key: "g1", contentMarkdown: pick(locale, "Release Engineering", "发布工程") },
        { key: "c1", parentKey: "g1", contentMarkdown: pick(locale, "Smoke test one-command Docker self-host", "冒烟测试 Docker 一键自托管"), checked: false },
        { key: "c2", parentKey: "g1", contentMarkdown: pick(locale, "Publish image digest and SBOM", "发布镜像摘要与 SBOM"), checked: false },
        { key: "c3", parentKey: "g1", contentMarkdown: pick(locale, "Rehearse upgrade and rollback", "演练升级与回滚"), checked: true },
        { key: "g2", contentMarkdown: pick(locale, "Docs & Release Notes", "文档与发布说明") },
        { key: "c4", parentKey: "g2", contentMarkdown: pick(locale, "Publish release notes", "发布版本发布说明"), checked: false, embedTaskKey: "releaseNotesTask" },
        { key: "c5", parentKey: "g2", contentMarkdown: pick(locale, "Record 90-second sandbox walkthrough", "录制 90 秒沙盒演示"), checked: false },
        { key: "g3", contentMarkdown: pick(locale, "Community & Launch", "社区与发布") },
        { key: "c6", parentKey: "g3", contentMarkdown: pick(locale, "Draft launch blog post", "撰写发布博客"), checked: false },
        { key: "c7", parentKey: "g3", contentMarkdown: pick(locale, "Prepare Hacker News / Show HN FAQ", "准备 Hacker News / Show HN 答疑"), checked: false },
      ],
    },
    {
      docKey: "mobileQa",
      nodes: [
        { key: "a1", contentMarkdown: "Android 15 · Pixel 8" },
        { key: "a2", parentKey: "a1", contentMarkdown: pick(locale, "Offline outbox replay 50 mutations", "离线 outbox 重放 50 条变更"), checked: false, embedTaskKey: "outboxReplay" },
        { key: "a3", parentKey: "a1", contentMarkdown: pick(locale, "Keyboard inset flicker regression", "键盘 inset 闪烁回归"), checked: false },
        { key: "a4", parentKey: "a1", contentMarkdown: pick(locale, "Bundled editor shell cold start < 1s", "捆绑编辑器壳冷启动 < 1s"), checked: true },
        { key: "b1", contentMarkdown: "iOS 18 · iPhone 15" },
        { key: "b2", parentKey: "b1", contentMarkdown: pick(locale, "Share extension entitlement check", "分享扩展 entitlement 检查"), checked: false },
        { key: "b3", parentKey: "b1", contentMarkdown: pick(locale, "Offline shell safe-area and keyboard avoidance", "离线壳安全区与键盘避让"), checked: true },
      ],
    },
  ];
}

function dailyEntries(locale: DatasetLocale): readonly DatasetDailySpec[] {
  return [-2, -1, 0, 1, 2, 3].map((offset) => ({
    dayOffset: offset,
    heading: offset === 0 ? pick(locale, "## Daily Review Draft", "## 今日复盘草稿") : pick(locale, "## Daily Focus · {date}", "## 今日重点 · {date}"),
    items: offset === 0
      ? [
        { contentMarkdown: pick(locale, "Record the highest-leverage decision today", "记录今天最有价值的一次决策"), checked: true, noteMarkdown: pick(locale, "Moved verification into CommandPipeline prepare.", "把校验收进 CommandPipeline prepare 阶段。"), embedTaskKey: "scopeAudit" },
        { contentMarkdown: pick(locale, "Check unfinished launch plan items", "检查发布计划未完成项"), checked: false, noteMarkdown: pick(locale, "Four items remain before release.", "发布前还剩 4 项。") },
        { contentMarkdown: pick(locale, "Review permission-anxiety interview quotes", "整理访谈中的权限焦虑引述"), checked: false },
      ]
      : [
        { contentMarkdown: pick(locale, `Review key progress for {date}`, `回顾 {date} 的关键进展`), checked: true },
        { contentMarkdown: pick(locale, `Plan focus block for {date}`, `为 {date} 安排专注时段`), checked: offset < 0, ...(offset > 0 ? { noteMarkdown: pick(locale, "Start with release notes in the morning.", "建议上午优先处理发布说明。") } : {}) },
        { contentMarkdown: pick(locale, `Capture a quick thought for {date}`, `记录 ${"{date}"} 的随手想法`), checked: false, noteMarkdown: pick(locale, "Capture first, organize later.", "先记下来，稍后再整理。") },
      ],
    extraNodes: [
      offset === 0 ? pick(locale, "Late note: FTS5 p95 latency stayed under 20ms after reindex.", "晚间补记：重建索引后 FTS5 p95 延迟保持在 20ms 以内。") : pick(locale, "Daily log {date}: synced 6 items from outbox.", "日志 {date}：从 outbox 同步了 6 条变更。"),
    ],
  }));
}

export function buildRichWorkPart(locale: DatasetLocale): RichWorkPart {
  return { projects: projects(locale), tasks: tasks(locale), outlines: outlines(locale), dailyEntries: dailyEntries(locale) };
}

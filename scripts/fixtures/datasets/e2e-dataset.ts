import { asAgentStepId, asApprovalId, asSpaceId, formatLocalIsoDate, shiftLocalCalendarDate } from "../../../packages/core/src/index.ts";
import { createInkadeClient } from "../../../packages/sdk/src/index.ts";
import type { DatasetLocale, DatasetSeedManifest } from "./types.ts";
import { pick } from "./rich/util.ts";

export interface SeedE2EDatasetOptions {
  readonly baseUrl: string;
  readonly locale?: DatasetLocale;
  readonly referenceDate?: Date;
}

export async function seedE2EDataset(options: SeedE2EDatasetOptions): Promise<{ readonly manifest: DatasetSeedManifest; readonly warnings: readonly string[] }> {
  const client = createInkadeClient({ baseUrl: options.baseUrl });
  const locale = options.locale ?? "zh-CN";
  const now = options.referenceDate ?? new Date();
  const today = formatLocalIsoDate(now);
  const tomorrow = formatLocalIsoDate(shiftLocalCalendarDate(now, 1));
  const warnings: string[] = [];

  const space = await client.spaces.create({
    name: pick(locale, "E2E Sandbox", "E2E 测试沙盒"),
    slug: "e2e-sandbox",
    icon: "Layers",
    color: "indigo",
    defaultKind: "article",
  });
  const outline = await client.documents.create({
    spaceId: space.id,
    kind: "outline",
    title: pick(locale, "E2E Outline", "E2E 大纲"),
    tags: ["e2e"],
  });
  const rootNode = await client.outlineNodes.create({
    documentId: outline.id,
    contentMarkdown: pick(locale, "Verify offline sync and conflict recovery", "验证离线同步与冲突恢复"),
  });
  await client.outlineNodes.create({
    documentId: outline.id,
    parentNodeId: rootNode.id,
    contentMarkdown: pick(locale, "Confirm Mermaid and KaTeX render offline", "确认 Mermaid 与 KaTeX 离线渲染"),
    checked: true,
  });
  const article = await client.documents.create({
    spaceId: space.id,
    kind: "article",
    title: pick(locale, "E2E Article · Scope Enforcement", "E2E 文章 · 作用域强制"),
    contentMarkdown: pick(
      locale,
      "# E2E Article\n\nScope boundaries are enforced in SQL.\n\n> Verify **server-side** permissions.\n",
      "# E2E 文章\n\n作用域边界在 SQL 层强制执行。\n\n> 验证**服务端**权限。\n",
    ),
    tags: ["e2e", "security"],
    pinned: true,
  });
  const clip = await client.documents.create({
    spaceId: asSpaceId("spc_inbox"),
    kind: "clip",
    title: pick(locale, "E2E Clip · Offline Capture", "E2E 剪藏 · 离线采集"),
    contentMarkdown: pick(locale, "Queued reading note for E2E triage.", "用于 E2E 整理的排队阅读笔记。"),
    tags: ["e2e", "reading"],
    sourceUrl: "https://example.com/e2e-clip",
  });
  const daily = await client.documents.getDaily(today);
  await client.outlineNodes.create({
    documentId: daily.document.id,
    contentMarkdown: pick(locale, "Daily E2E standup: verify [[E2E Article · Scope Enforcement]]", "每日 E2E 站会：验证 [[E2E 文章 · 作用域强制]]"),
  });

  const project = await client.projects.create({
    spaceId: space.id,
    slug: "e2e-project",
    keyPrefix: "E2EP",
    name: pick(locale, "E2E Project", "E2E 项目"),
    summary: pick(locale, "Minimal project fixture for end-to-end tests.", "用于端到端测试的最小项目数据。"),
    status: "in_progress",
    startDate: today,
    targetDate: tomorrow,
    properties: { budget: 1000, teamSize: 2, risk: "low" },
  });
  await client.projects.createMilestone(project.id, {
    name: pick(locale, "E2E Milestone", "E2E 里程碑"),
    targetDate: tomorrow,
    sortOrder: 10,
  });

  const states = await client.workflows.listStates();
  const defaultState = states.find((s) => s.isDefault) ?? states.find((s) => s.category === "unstarted");
  if (!defaultState) throw new Error("No default workflow state available");
  const todoId = defaultState.id;
  const startedId = states.find((s) => s.category === "started")?.id ?? todoId;
  const taskOne = await client.tasks.create({
    spaceId: space.id,
    projectId: project.id,
    title: pick(locale, "E2E Task · Today", "E2E 待办 · 今天"),
    statusId: startedId,
    priority: "p1",
    scheduledDate: today,
    tags: ["e2e"],
  });
  await client.tasks.create({
    spaceId: space.id,
    projectId: project.id,
    title: pick(locale, "E2E Task · Tomorrow", "E2E 待办 · 明天"),
    statusId: todoId,
    priority: "p2",
    scheduledDate: tomorrow,
    tags: ["e2e"],
  });
  const doneTask = await client.tasks.create({
    spaceId: space.id,
    projectId: project.id,
    title: pick(locale, "E2E Task · Completed", "E2E 待办 · 已完成"),
    statusId: todoId,
    priority: "p3",
    tags: ["e2e"],
  });
  await client.tasks.complete(doneTask.id, true);

  const comment = await client.comments.create({
    targetType: "document",
    targetId: article.id,
    anchorKind: "text_quote",
    color: "amber",
    anchor: { quote: pick(locale, "Scope boundaries", "作用域边界") },
    bodyMarkdown: pick(locale, "Anchored E2E highlight comment.", "E2E 文本高亮评论。"),
  });
  await client.comments.reply(comment.id, {
    bodyMarkdown: pick(locale, "Agent follow-up for E2E verification.", "用于 E2E 校验的 Agent 回复。"),
    authorType: "agent",
    authorName: "Codex",
  });

  const binding = await client.threadBindings.upsert({
    target: { entityType: "document", entityId: article.id },
    adeKind: "codex",
    externalThreadId: "e2e_thread_001",
    title: pick(locale, "E2E Agent Review", "E2E Agent 评审"),
    status: "waiting_input",
    unreadResult: true,
    lastSummary: pick(locale, "Ready for human review in E2E.", "等待人工在 E2E 中评审。"),
    progressSteps: [
      { id: asAgentStepId("step_1"), label: pick(locale, "Inspect article scope", "检查文章作用域"), status: "completed" },
      { id: asAgentStepId("step_2"), label: pick(locale, "Await human sign-off", "等待人工确认"), status: "running" },
    ],
    pendingApproval: {
      id: asApprovalId("e2e_approval_001"),
      action: pick(locale, "Append E2E verification note", "追加 E2E 验证说明"),
      risk: "low",
      requestKind: "approval",
      context: pick(locale, "Adds a short verification note to the article.", "向文章追加一段简短验证说明。"),
      options: [pick(locale, "Approve", "批准"), pick(locale, "Skip", "跳过")],
      urgency: "normal",
      diffPreview: { oldSnippet: "Scope boundaries", newSnippet: "Scope boundaries verified" },
      expiresAt: new Date(now.getTime() + 60 * 60_000).toISOString(),
      decision: null,
      decisionNote: null,
      decidedAt: null,
    },
  });

  const token = await client.tokens.create({
    name: pick(locale, "E2E Read Token", "E2E 只读令牌"),
    scope: { permission: "read", spaceIds: [space.id], includeDescendants: true, denyHardDelete: true },
  });

  await client.search.reindex().catch((error: unknown) => {
    warnings.push(`reindex: ${error instanceof Error ? error.message : String(error)}`);
  });

  const manifest: DatasetSeedManifest = {
    locale,
    profile: "e2e",
    spaces: { sandbox: space.id },
    docs: { article: article.id, clip: clip.id, outline: outline.id, daily: daily.document.id },
    projects: { project: project.id },
    tasks: { today: taskOne.id, completed: doneTask.id },
    objects: {},
    threads: { review: binding.id },
    templates: {},
    savedViews: {},
    contextPacks: {},
    publicSites: {},
    tokens: { read: token.token.id },
    webhooks: {},
    attachments: {},
    counts: { spaces: 1, docs: 4, projects: 1, tasks: 3, comments: 2, threads: 1, tokens: 1 },
  };
  return { manifest, warnings };
}

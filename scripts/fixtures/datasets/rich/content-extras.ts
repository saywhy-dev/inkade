import type {
  DatasetArtifactSpec,
  DatasetAttachmentSpec,
  DatasetBridgeSessionSpec,
  DatasetCommentSpec,
  DatasetContextPackSpec,
  DatasetImportNoteSpec,
  DatasetLinkSpec,
  DatasetLocale,
  DatasetObjectSpec,
  DatasetObjectTypeSpec,
  DatasetPdfSpec,
  DatasetPublicSiteSpec,
  DatasetSavedViewSpec,
  DatasetScopeRuleSpec,
  DatasetTemplateSpec,
  DatasetThreadSpec,
  DatasetTokenSpec,
  DatasetWebhookSpec,
} from "../types.ts";
import { pick } from "./util.ts";

export interface RichExtrasPart {
  readonly artifacts: readonly DatasetArtifactSpec[];
  readonly attachments: readonly DatasetAttachmentSpec[];
  readonly objectTypes: readonly DatasetObjectTypeSpec[];
  readonly objects: readonly DatasetObjectSpec[];
  readonly links: readonly DatasetLinkSpec[];
  readonly comments: readonly DatasetCommentSpec[];
  readonly threads: readonly DatasetThreadSpec[];
  readonly bridgeSessions: readonly DatasetBridgeSessionSpec[];
  readonly templates: readonly DatasetTemplateSpec[];
  readonly savedViews: readonly DatasetSavedViewSpec[];
  readonly contextPacks: readonly DatasetContextPackSpec[];
  readonly publicSites: readonly DatasetPublicSiteSpec[];
  readonly tokens: readonly DatasetTokenSpec[];
  readonly scopeRules: readonly DatasetScopeRuleSpec[];
  readonly webhooks: readonly DatasetWebhookSpec[];
  readonly importNotes: readonly DatasetImportNoteSpec[];
  readonly pdf: DatasetPdfSpec;
  readonly tagMeta: Readonly<Record<string, { readonly displayName?: string; readonly color?: string; readonly icon?: string; readonly description?: string }>>;
}

function artifacts(locale: DatasetLocale): readonly DatasetArtifactSpec[] {
  const zh = locale === "zh-CN";
  const budgetHtml = `<!doctype html><html><head><title>${zh ? "Token 预算计算器" : "Token Budget Calculator"}</title><meta charset="utf-8"><style>
    body{margin:0;font-family:ui-sans-serif,system-ui,sans-serif;background:var(--background,#faf9f6);color:var(--foreground,#1c1917);padding:16px}
    .grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}.card{border:1px solid rgba(120,120,120,.25);border-radius:12px;padding:12px;background:rgba(255,255,255,.4)}
    input[type=range]{width:100%} .bar{height:10px;border-radius:999px;background:rgba(0,0,0,.08);overflow:hidden;margin-top:8px}.fill{height:100%;background:linear-gradient(90deg,#6366f1,#22c55e);border-radius:999px}
    .num{font-variant-numeric:tabular-nums;font-size:24px;font-weight:700}
  </style></head><body>
    <div class="grid"><div class="card"><label>${zh ? "文档数" : "Docs"} <b id="d">12</b></label><input id="dr" type="range" min="1" max="40" value="12"><label>${zh ? "每篇 token" : "Tokens per doc"} <b id="t">350</b></label><input id="tr" type="range" min="100" max="1200" step="50" value="350"></div>
    <div class="card"><label>${zh ? "预算" : "Budget"} <b id="b">12000</b> tokens</label><input id="br" type="range" min="2000" max="30000" step="1000" value="12000"><div class="bar"><div id="f" class="fill" style="width:35%"></div></div></div></div>
    <div class="card" style="margin-top:12px"><div>${zh ? "预计使用" : "Estimated usage"} <span id="u" class="num">4200</span> / <span id="bt">12000</span></div><div id="msg" style="margin-top:6px;color:#6b7280">${zh ? "预算充足，可加入 1-hop 链接扩展。" : "Budget available; 1-hop link expansion fits."}</div></div>
    <script>const d=document.getElementById('d'),t=document.getElementById('t'),b=document.getElementById('b'),dr=document.getElementById('dr'),tr=document.getElementById('tr'),br=document.getElementById('br');function upd(){d.textContent=dr.value;t.textContent=tr.value;b.textContent=br.value;const u=+dr.value*+tr.value;document.getElementById('u').textContent=u;document.getElementById('bt').textContent=br.value;document.getElementById('f').style.width=Math.min(100,u/+br.value*100)+'%';document.getElementById('msg').textContent=u>+br.value?'${zh ? "超出预算，考虑 summary-only 或降低 maxTokens。" : "Over budget; consider summary-only or lowering maxTokens."}':'${zh ? "预算充足，可加入 1-hop 链接扩展。" : "Budget available; 1-hop link expansion fits."}'}dr.oninput=upd;tr.oninput=upd;br.oninput=upd;upd();</script>
  </body></html>`;
  const contrastHtml = `<!doctype html><html><head><title>${zh ? "皮肤对比度预览" : "Skin Contrast Preview"}</title><meta charset="utf-8"><style>
    body{margin:0;font-family:system-ui,sans-serif;padding:14px;background:var(--background,#fff);color:var(--foreground,#111)}
    .swatches{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}.sw{border-radius:10px;padding:10px;border:1px solid rgba(120,120,120,.25);font-size:12px}
    button{margin-top:10px;padding:8px 12px;border-radius:999px;border:0;background:#4f46e5;color:white;font-weight:600;cursor:pointer}
  </style></head><body><div class="swatches"><div class="sw" style="background:#f6f5f1;color:#1c1917">Canvas</div><div class="sw" style="background:#ffffff;color:#1c1917">Raised</div><div class="sw" style="background:#4f46e5;color:#fff">Accent</div><div class="sw" style="background:#fee2e2;color:#991b1b">Danger</div></div>
  <button id="b">${zh ? "切换对比度检查" : "Toggle contrast check"}</button><div id="o" style="margin-top:10px;font-size:13px">${zh ? "当前：正文对比度 13.1:1 · UI 控件 5.8:1" : "Current: body contrast 13.1:1 · UI controls 5.8:1"}</div>
  <script>let dark=false;const b=document.getElementById('b'),o=document.getElementById('o');b.onclick=()=>{dark=!dark;document.body.style.background=dark?'#0e1015':'#ffffff';document.body.style.color=dark?'#f4f4f5':'#111827';o.textContent=dark?'${zh ? "深色模式：正文对比度 14.2:1 · 控件 6.1:1" : "Dark: body contrast 14.2:1 · controls 6.1:1"}':'${zh ? "浅色模式：正文对比度 13.1:1 · 控件 5.8:1" : "Light: body contrast 13.1:1 · controls 5.8:1"}'};</script></body></html>`;
  return [
    { key: "tokenCalculator", docKey: "contextGuide", title: pick(locale, "Token Budget Calculator", "Token 预算计算器"), htmlSource: budgetHtml, fallbackMarkdown: "| Docs | Tokens/doc | Budget |\n| --- | --- | --- |\n| 12 | 350 | 12000 |", heightPx: 360, capabilities: { theme: true, sources: true, comment: true, network: "none" }, handoffNote: pick(locale, "Tighten the over-budget empty-state copy.", "请把超预算空状态文案再收短一些。") },
    { key: "skinContrast", docKey: "calmUi", title: pick(locale, "Skin Contrast Preview", "皮肤对比度预览"), htmlSource: contrastHtml, fallbackMarkdown: "| Token | Light | Dark |\n| --- | --- | --- |\n| Canvas | #f6f5f1 | #0e1015 |", heightPx: 300, capabilities: { theme: true, sources: false, comment: true, network: "none" }, handoffNote: pick(locale, "Verify every skin reuses the same contrast hints.", "确认所有皮肤复用同一组对比度提示。") },
  ];
}

function attachments(locale: DatasetLocale): readonly DatasetAttachmentSpec[] {
  const zh = locale === "zh-CN";
  return [
    {
      key: "scopeChecklist", filename: "scope-pushdown-checklist.md", mimeType: "text/markdown",
      content: zh ? "# Scope 下推检查清单\n\n- [x] REST 列表端点\n- [x] MCP 工具\n- [x] Events SSE\n- [x] Sync pull/checksums\n- [x] FTS5 搜索\n- [x] RAG 向量检索\n" : "# Scope Pushdown Checklist\n\n- [x] REST list endpoints\n- [x] MCP tools\n- [x] Events SSE\n- [x] Sync pull/checksums\n- [x] FTS5 search\n- [x] RAG vector search\n",
      extractedText: zh ? "Scope 下推检查清单：6 项已完成。" : "Scope pushdown checklist: 6 items complete.",
      bind: { targetKind: "doc", targetKey: "rfcOpenObjects", role: "attachment" },
    },
    {
      key: "benchCsv", filename: "benchmark-results.csv", mimeType: "text/csv",
      content: "scenario,p50_ms,p95_ms\nscoped_list,4,11\nfts5_search,6,18\nartifact_cold_start,120,240\n",
      bind: { targetKind: "doc", targetKey: "releaseNotes", role: "companion" },
    },
    {
      key: "brandIcon", filename: "inkade-app-icon.png", mimeType: "image/png", content: "__REPO_ICON_PNG__",
      bind: { targetKind: "doc", targetKey: "positioning", role: "cover" },
    },
  ];
}

function objectTypes(locale: DatasetLocale): readonly DatasetObjectTypeSpec[] {
  return [
    { typeId: "custom:experiment", name: pick(locale, "Experiment", "实验"), pluralName: pick(locale, "Experiments", "实验"), icon: "zap", description: pick(locale, "Controlled product or platform experiments with hypothesis, status and measured uplift.", "带假设、状态和实测提升幅度的受控产品/平台实验。"), defaultLayout: "cards", allowAgentWrite: true },
    { typeId: "custom:book", name: pick(locale, "Book", "书籍"), pluralName: pick(locale, "Books", "书籍"), icon: "bookmark", description: pick(locale, "Reading list entries with author, reading status, rating and page progress.", "包含作者、阅读状态、评分与页数进度的阅读清单。"), defaultLayout: "table", allowAgentWrite: false },
    { typeId: "custom:customer_feedback", name: pick(locale, "Customer Feedback", "客户反馈"), pluralName: pick(locale, "Customer Feedback", "客户反馈"), icon: "bell", description: pick(locale, "Inbound product feedback linked to interviews, launch docs and experiments.", "关联访谈、发布文档与实验的入站产品反馈。"), defaultLayout: "board", allowAgentWrite: true },
  ];
}

function objects(locale: DatasetLocale): readonly DatasetObjectSpec[] {
  const exp = (key: string, titleEn: string, titleZh: string, summaryEn: string, summaryZh: string, spaceKey: string, data: Record<string, unknown>, tags: readonly string[]): DatasetObjectSpec => ({ key, typeId: "custom:experiment", spaceKey, title: pick(locale, titleEn, titleZh), summary: pick(locale, summaryEn, summaryZh), icon: "zap", data, tags });
  const book = (key: string, titleEn: string, titleZh: string, summaryEn: string, summaryZh: string, data: Record<string, unknown>): DatasetObjectSpec => ({ key, typeId: "custom:book", spaceKey: "reading", title: pick(locale, titleEn, titleZh), summary: pick(locale, summaryEn, summaryZh), icon: "bookmark", data, tags: ["reading"] });
  const fb = (key: string, titleEn: string, titleZh: string, summaryEn: string, summaryZh: string, data: Record<string, unknown>, tags: readonly string[]): DatasetObjectSpec => ({ key, typeId: "custom:customer_feedback", spaceKey: "feedback", title: pick(locale, titleEn, titleZh), summary: pick(locale, summaryEn, summaryZh), icon: "bell", data, tags });
  return [
    exp("exp1", "Context Pack Link-Hop Expansion", "上下文包一跳链接扩展", "Measure whether 1-hop wikilink expansion improves retrieval recall without blowing token budgets.", "评估一跳双向链接扩展能否在预算内提升检索召回。", "research", { hypothesis: pick(locale, "1-hop expansion raises recall@10 by 18% at 12k budget", "12k 预算下一跳扩展把 recall@10 提升 18%"), status: "running", uplift: 12.5, sampleSize: 240, launchedDayOffset: -5, verified: false, owner: "Maya", relatedDocKey: "contextGuide" }, ["experiment", "context", "agents"]),
    exp("exp2", "Adaptive RAG Chunking (CJK)", "自适应 RAG 分块（中英混排）", "Chunk Chinese/English mixed documents on semantic boundaries instead of fixed token windows.", "按语义边界切分中英混排文档，而不是固定 token 窗口。", "research", { hypothesis: pick(locale, "Semantic chunking improves faithfulness by 20%", "语义分块把忠实度提升 20%"), status: "shipped", uplift: 23.4, sampleSize: 1200, launchedDayOffset: -18, verified: true, owner: "Jonas", relatedDocKey: "rfcScope" }, ["experiment", "architecture"]),
    exp("exp3", "Speculative Outline Rollover", "推测式大纲滚动", "Precompute tomorrow's daily outline from recurring tasks during idle time.", "空闲时根据重复任务预计算明日大纲。", "mobile", { hypothesis: pick(locale, "Pre-rollover cuts daily open time by 30%", "预计算把每日打开耗时降低 30%"), status: "planned", uplift: 0, sampleSize: 0, verified: false, owner: "Jonas", relatedDocKey: "mobileArch" }, ["experiment"]),
    exp("exp4", "Batch Comment Wake Coalescer", "批量评论唤醒合并器", "Batch multiple highlight comments into a single agent wake event.", "把多条高亮评论合并为单次 Agent 唤醒。", "design", { hypothesis: pick(locale, "1.5s debounce coalesces 3x wakes", "1.5 秒防抖可合并 3 倍唤醒"), status: "shipped", uplift: 41.0, sampleSize: 650, launchedDayOffset: -11, verified: true, owner: "Maya", relatedDocKey: "wakeSpec" }, ["experiment", "agents"]),
    exp("exp5", "Local Embedding Cache", "本地向量缓存", "Cache Orama embeddings in IndexedDB across sessions for offline semantic search.", "跨会话缓存 Orama 向量以支持离线语义搜索。", "research", { hypothesis: pick(locale, "Caching reduces cold query latency by 60%", "缓存把冷查询延迟降低 60%"), status: "archived", uplift: -2.1, sampleSize: 90, launchedDayOffset: -40, verified: false, owner: "Jonas", relatedDocKey: "syncDoc" }, ["experiment"]),
    book("book1", "Designing Data-Intensive Applications", "《数据密集型应用系统设计》", "Foundational text on reliability, scalability and maintainability of data systems.", "关于数据系统可靠性、可扩展性与可维护性的基础著作。", { author: "Martin Kleppmann", status: "reading", rating: 5, pagesRead: 420, format: "paper" }),
    book("book2", "A Philosophy of Software Design", "《软件设计的哲学》", "Deep modules, information hiding and managing complexity budgets.", "深模块、信息隐藏与复杂度预算管理。", { author: "John Ousterhout", status: "finished", rating: 5, pagesRead: 190, finishedDayOffset: -22, format: "ebook" }),
    book("book3", "Thinking in Systems", "《系统之美》", "Systems thinking primer with feedback loops and leverage points.", "关于反馈回路与杠杆点的系统思考入门。", { author: "Donella Meadows", status: "finished", rating: 4, pagesRead: 240, finishedDayOffset: -60, format: "audio" }),
    book("book4", "The Pragmatic Programmer", "《程序员修炼之道》", "Classic engineering craft habits, from DRY to tracer bullets.", "从 DRY 到曳光弹的经典工程实践习惯。", { author: "Andrew Hunt & David Thomas", status: "reading", rating: 4, pagesRead: 96, format: "ebook" }),
    book("book5", "How to Take Smart Notes", "《卡片笔记写作法》", "Zettelkasten method adapted to modern tools.", "适配现代工具的卡片盒笔记法。", { author: "Sönke Ahrens", status: "queued", rating: 0, pagesRead: 0, format: "ebook" }),
    fb("fb1", "Add one-click sample workspace seeding", "增加一键填充示例工作区", "New self-hosters want to explore a populated workspace before connecting their own data.", "新自托管用户希望先体验有数据的工作区再连接自己的数据。", { source: "GitHub Discussion #42", sentiment: "positive", priority: "p1", area: "editor", responded: true, link: "https://github.com/saywhy-dev/inkade/discussions/42" }, ["feedback", "product"]),
    fb("fb2", "Mobile offline conflicts feel confusing", "移动端离线冲突提示让人困惑", "Conflict banner wording does not explain which version will win.", "冲突横幅没有说明最终会保留哪个版本。", { source: pick(locale, "Interview 02", "访谈 02"), sentiment: "negative", priority: "p1", area: "mobile", responded: false }, ["feedback", "mobile"]),
    fb("fb3", "Want per-token audit log export", "希望按令牌导出审计日志", "Security teams want to export which agent token read which space.", "安全团队希望导出哪个 Agent 令牌读了哪个空间。", { source: pick(locale, "Support email", "支持邮件"), sentiment: "neutral", priority: "p2", area: "security", responded: false }, ["feedback", "security"]),
    fb("fb4", "Outline drag-and-drop on tablet", "平板端大纲拖拽排序", "Tablet users expect long-press drag to reorder outline nodes.", "平板用户希望长按拖拽重排大纲节点。", { source: "X / Twitter", sentiment: "positive", priority: "p2", area: "editor", responded: true }, ["feedback"]),
    fb("fb5", "Offline clips should queue images", "离线剪藏应排队上传图片", "Clipper captures on a train should upload images when back online.", "地铁里的剪藏在恢复网络后应补传图片。", { source: pick(locale, "Interview 01", "访谈 01"), sentiment: "neutral", priority: "p3", area: "sync", responded: false }, ["feedback"]),
  ];
}

function links(): readonly DatasetLinkSpec[] {
  return [
    { src: { kind: "doc", key: "rfcOpenObjects" }, dst: { kind: "doc", key: "hero" }, relationKind: "relates_to" },
    { src: { kind: "doc", key: "rfcOpenObjects" }, dst: { kind: "doc", key: "rfcScope" }, relationKind: "relates_to" },
    { src: { kind: "doc", key: "contextGuide" }, dst: { kind: "doc", key: "hero" }, relationKind: "relates_to" },
    { src: { kind: "doc", key: "launchPlan" }, dst: { kind: "doc", key: "releaseNotes" }, relationKind: "derived_from" },
    { src: { kind: "doc", key: "positioning" }, dst: { kind: "doc", key: "interviewNotes" }, relationKind: "derived_from" },
    { src: { kind: "doc", key: "researchRoadmap" }, dst: { kind: "doc", key: "competitive" }, relationKind: "relates_to" },
    { src: { kind: "doc", key: "mobileArch" }, dst: { kind: "doc", key: "syncDoc" }, relationKind: "relates_to" },
    { src: { kind: "doc", key: "calmUi" }, dst: { kind: "doc", key: "componentAudit" }, relationKind: "relates_to" },
    { src: { kind: "object", key: "exp1" }, dst: { kind: "doc", key: "contextGuide" }, relationKind: "derived_from" },
    { src: { kind: "object", key: "book1" }, dst: { kind: "doc", key: "clipWal" }, relationKind: "relates_to" },
    { src: { kind: "object", key: "fb2" }, dst: { kind: "doc", key: "mobileArch" }, relationKind: "relates_to" },
    { src: { kind: "task", key: "releaseNotesTask" }, dst: { kind: "doc", key: "releaseNotes" }, relationKind: "governs" },
    { src: { kind: "project", key: "launch" }, dst: { kind: "doc", key: "launchPlan" }, relationKind: "governs" },
    { src: { kind: "doc", key: "rfcAudit" }, unresolvedKey: "RFC-017: Memory Consolidation Pipeline", relationKind: "relates_to" },
  ];
}

function comments(locale: DatasetLocale): readonly DatasetCommentSpec[] {
  return [
    { key: "c1", target: { kind: "doc", key: "rfcOpenObjects" }, anchorKind: "text_quote", color: "sky", quote: pick(locale, "Built-in entity types stay immutable", "内置实体保持不可变"), bodyMarkdown: pick(locale, "Nice boundary — built-ins stay stable while custom types reuse the command pipeline.", "边界很清晰：内置类型稳定，自定义类型复用命令管线。"), replies: [{ bodyMarkdown: pick(locale, "Agreed. Also keeps the sync manifest hash byte-for-byte stable.", "同意，也保持 Sync manifest 哈希逐字节稳定。"), authorType: "agent", authorName: "Claude Code" }] },
    { key: "c2", target: { kind: "doc", key: "releaseNotes" }, anchorKind: "text_quote", color: "emerald", quote: pick(locale, "Open Object Registry", "开放对象注册表"), bodyMarkdown: pick(locale, "Mention that custom types can define typed properties and comments.", "应该提到自定义类型可以定义类型化属性并支持评论。"), replies: [{ bodyMarkdown: pick(locale, "Added to highlights.", "已补充到亮点部分。") }], resolve: true },
    { key: "c3", target: { kind: "doc", key: "calmUi" }, anchorKind: "text_quote", color: "amber", quote: pick(locale, "Motion explains state", "动效解释状态"), bodyMarkdown: pick(locale, "Document reduced-motion fallback duration tokens here?", "这里是否补充 reduced-motion 回退时长令牌？"), replies: [{ bodyMarkdown: pick(locale, "Yes — 0ms when prefers-reduced-motion is set.", "是，prefers-reduced-motion 下为 0ms。") }], resolve: true, reopen: true },
    { key: "c4", target: { kind: "task", key: "syncStress" }, anchorKind: "entity", color: "rose", bodyMarkdown: pick(locale, "Blocked on connection pool metrics. Please attach p99 fanout numbers before Thursday.", "阻塞于连接池指标，请在周四前附上 p99 扇出数据。"), replies: [{ bodyMarkdown: pick(locale, "Ack. Collecting p99 fanout across 200 clients; preliminary p95 is 38 ms.", "收到，正在收集 200 客户端 p99 扇出；初步 p95 为 38ms。"), authorType: "agent", authorName: "Codex" }] },
    { key: "c5", target: { kind: "project", key: "launch" }, anchorKind: "entity", color: "amber", bodyMarkdown: pick(locale, "Launch owners confirmed: Docs (Jonas), Release Engineering (Maya), Community (Priya).", "发布负责人已确认：文档 Jonas，发布工程 Maya，社区 Priya。"), replies: [{ bodyMarkdown: pick(locale, "Confirmed on weekly review.", "每周回顾已确认。") }], resolve: true },
    { key: "c6", target: { kind: "object", key: "exp1" }, anchorKind: "entity", color: "violet", bodyMarkdown: pick(locale, "Hypothesis uses recall@10 on 240 queries; compare against no-expansion baseline.", "假设基于 240 条查询的 recall@10，需对比无扩展基线。"), replies: [{ bodyMarkdown: pick(locale, "Baseline run queued; expects 12.5% uplift at 12k budget.", "基线运行已排队，预计 12k 预算下提升 12.5%。"), authorType: "agent", authorName: "Cursor" }] },
    { key: "c7", target: { kind: "object", key: "book1" }, anchorKind: "entity", color: "sky", bodyMarkdown: pick(locale, "Chapters 7–9 map directly onto the audit ledger design.", "第 7–9 章正好对应审计账本设计。") },
    { key: "c8", target: { kind: "doc", key: "mobileArch" }, anchorKind: "text_quote", color: "rose", quote: pick(locale, "every read comes from a SQLite replica", "每次读取来自 SQLite 副本"), bodyMarkdown: pick(locale, "What happens when the workspace exceeds device storage?", "当工作区超过设备存储时怎么办？"), replies: [{ bodyMarkdown: pick(locale, "Cold entities page on demand and local replica caps at recent 90 days.", "冷实体会按需分页，本地副本只保留最近 90 天。") }] },
  ];
}

function threads(locale: DatasetLocale): readonly DatasetThreadSpec[] {
  return [
    {
      key: "launchWarRoom", target: { kind: "project", key: "launch" }, adeKind: "claude-code", externalThreadId: "claude_code_launch_war_room_10",
      title: pick(locale, "Claude Code · v1.0 Launch War Room", "Claude Code · v1.0 发布作战室"), status: "running",
      lastSummary: pick(locale, "Comparing release checklist owners and drafting the final migration guide pass.", "核对发布清单负责人并起草最终迁移指南。"),
      runningMinutesAgo: 34, leaseMinutesFromNow: 95,
      steps: [
        { id: "lw-1", label: pick(locale, "Read launch plan and release notes", "阅读发布计划与发布说明"), status: "completed", durationMs: 5100 },
        { id: "lw-2", label: pick(locale, "Verify Docker compose smoke test steps", "核对 Docker Compose 冒烟步骤"), status: "completed", durationMs: 12800 },
        { id: "lw-3", label: pick(locale, "Draft migration guide caveats", "起草迁移指南注意事项"), status: "running" },
      ],
      activities: [
        { id: "la-1", kind: "plan", summary: pick(locale, "Split launch readiness into docs, image and announcement tracks.", "把发布就绪拆成文档、镜像与公告三条线。"), minutesAgo: 34 },
        { id: "la-2", kind: "action", summary: pick(locale, "Ran verification against release notes checklist.", "已按发布说明清单完成校验。"), minutesAgo: 22 },
      ],
    },
    {
      key: "launchPlanApproval", target: { kind: "doc", key: "launchPlan" }, adeKind: "codex", externalThreadId: "codex_launch_plan_approval_11",
      title: pick(locale, "Codex · Launch Plan Final Review", "Codex · 发布计划终审"), status: "waiting_input",
      lastSummary: pick(locale, "Ready to append the launch week monitoring rota; needs approval.", "准备追加发布周监控轮值，等待审批。"),
      runningMinutesAgo: 18, leaseMinutesFromNow: 120,
      approval: {
        id: "apr_launch_rota_01", action: pick(locale, "Append monitoring rota section to the launch plan", "向发布计划追加监控轮值章节"), risk: "medium",
        context: pick(locale, "Adds a 7-day on-call rota with two rotations and escalation contacts.", "新增 7 天值班轮值与升级联系人。"),
        options: [pick(locale, "Approve as drafted", "按草稿批准"), pick(locale, "Approve weekday-only", "仅批准工作日轮值"), pick(locale, "Skip for launch", "发布前跳过")],
        urgency: "high", oldSnippet: "## Launch checklist", newSnippet: "## Launch week monitoring rota\n\n- Days 1–3: Maya\n- Days 4–7: Jonas\n\n## Launch checklist", expiresMinutesFromNow: 240,
      },
      steering: [
        { id: "steer_lp_1", text: pick(locale, "Mention that weekend coverage is best-effort.", "注明周末覆盖为尽力而为。"), mode: "queued", minutesAgo: 4 },
        { id: "steer_lp_2", text: pick(locale, "Keep the rota table in the launch plan only.", "轮值表只放在发布计划中。"), mode: "queued", minutesAgo: 2 },
      ],
    },
    {
      key: "mobileAudit", target: { kind: "doc", key: "mobileArch" }, adeKind: "cursor", externalThreadId: "cursor_mobile_arch_audit_12",
      title: pick(locale, "Cursor · Mobile Offline Architecture Audit", "Cursor · 移动端离线架构审计"), status: "failed",
      lastSummary: pick(locale, "Timed out resolving wa-sqlite wasm loading path in the offline shell.", "离线壳解析 wa-sqlite wasm 路径超时。"),
      steps: [{ id: "mo-1", label: pick(locale, "Inspect Sync V3 consumer", "检查 Sync V3 消费端"), status: "completed" }, { id: "mo-2", label: pick(locale, "Resolve OPFS VFS wasm bundling", "解析 OPFS VFS wasm 打包"), status: "failed" }],
      activities: [{ id: "mo-a1", kind: "error", summary: pick(locale, "Could not resolve wa-sqlite.wasm in offline bundle.", "离线包无法解析 wa-sqlite.wasm。"), minutesAgo: 45 }],
    },
    {
      key: "contextFollowup", target: { kind: "doc", key: "contextGuide" }, parentKey: "launchWarRoom", adeKind: "codex", externalThreadId: "codex_context_guide_followup_13",
      title: pick(locale, "Codex · Context Pack Guide Follow-up", "Codex · 上下文包指南跟进"), status: "queued",
      lastSummary: pick(locale, "Queued to add the 1-hop link expansion benchmark table.", "已排队，准备补充一跳链接扩展基准表。"),
      steps: [{ id: "cg-1", label: pick(locale, "Wait for parent thread", "等待父线程完成"), status: "pending" }],
    },
    {
      key: "linkHopAnalysis", target: { kind: "object", key: "exp1" }, adeKind: "antigravity", externalThreadId: "antigravity_link_hop_experiment_14",
      title: pick(locale, "Antigravity · Link-Hop Experiment Analysis", "Antigravity · 一跳链接实验分析"), status: "completed", unreadResult: true,
      lastSummary: pick(locale, "Recall@10 improved 12.5% at 12k budget; recommend shipping behind flag.", "12k 预算下 recall@10 提升 12.5%，建议开关后上线。"),
      runningMinutesAgo: 130,
      steps: [{ id: "ex-1", label: pick(locale, "Run baseline retrieval", "运行基线检索"), status: "completed", durationMs: 42000 }, { id: "ex-2", label: pick(locale, "Compare 1-hop link expansion", "对比一跳链接扩展"), status: "completed", durationMs: 51300 }, { id: "ex-3", label: pick(locale, "Summarize recommendation", "总结建议"), status: "completed" }],
      activities: [{ id: "ex-a1", kind: "response", summary: pick(locale, "12.5% recall uplift with 8% token overhead; recommend enabling for research space.", "召回提升 12.5%，token 开销增加 8%，建议在研究空间启用。"), minutesAgo: 50 }],
    },
    {
      key: "clipperAudit", target: { kind: "task", key: "clipperFix" }, adeKind: "claude-code", externalThreadId: "claude_code_clipper_dom_16",
      title: pick(locale, "Claude Code · Clipper Shadow DOM Audit", "Claude Code · 剪藏 Shadow DOM 审计"), status: "running",
      lastSummary: pick(locale, "Comparing shadow root style isolation across dark-mode sites.", "对比暗色站点中的 shadow root 样式隔离。"), runningMinutesAgo: 12,
      steps: [{ id: "cl-1", label: pick(locale, "Reproduce on three dark sites", "在三个暗色站点复现"), status: "completed" }, { id: "cl-2", label: pick(locale, "Patch shared style tokens", "修复共享样式令牌"), status: "running" }],
    },
  ];
}

function templates(locale: DatasetLocale): readonly DatasetTemplateSpec[] {
  const zh = locale === "zh-CN";
  return [
    { key: "releaseTemplate", name: pick(locale, "Release Notes", "版本发布说明"), kind: "article", description: pick(locale, "Structured release notes with highlights, upgrade notes and benchmarks.", "包含亮点、升级说明与基准数据的结构化发布说明。"), contentMarkdown: zh ? "# 版本 {{version}} 发布说明\n\n## 亮点\n\n## 升级说明\n\n```bash\n# 命令\n```\n" : "# Release Notes {{version}}\n\n## Highlights\n\n## Upgrade Notes\n\n```bash\n# commands\n```\n" },
    { key: "weeklyReviewTemplate", name: pick(locale, "Weekly Review Outline", "每周回顾大纲"), kind: "outline", description: pick(locale, "Weekly engineering review headings and checklist scaffold.", "每周工程回顾标题与检查清单骨架。"), contentMarkdown: zh ? "## 本周完成\n## 进行中\n## 风险与阻塞\n" : "## Completed This Week\n## In Progress\n## Risks & Blockers\n" },
    { key: "meetingTemplate", name: pick(locale, "Meeting Notes", "会议纪要"), kind: "article", description: pick(locale, "Meeting notes with attendees, decisions and action items.", "包含参会人、决议与行动项的会议纪要。"), contentMarkdown: zh ? "# {{title}}\n\n- 日期：{{date}}\n- 参会人：\n\n## 议程\n\n## 决议\n\n## 行动项\n" : "# {{title}}\n\n- Date: {{date}}\n- Attendees:\n\n## Agenda\n\n## Decisions\n\n## Action items\n", applySpaceKey: "research", applyTitle: pick(locale, "Vector Index Benchmark", "向量索引基准评估") },
  ];
}

function savedViews(locale: DatasetLocale): readonly DatasetSavedViewSpec[] {
  return [
    { key: "archPinned", name: pick(locale, "Architecture Pinned", "置顶架构文档"), targetEntityType: "document", icon: "Bookmark", color: "emerald", displayMode: "grid", filter: { kind: "article", tag: "architecture", pinnedOnly: true, sortBy: "updatedAt", sortDir: "desc" }, visibleColumns: ["title", "tags", "updatedAt"], sortRules: [{ field: "updatedAt", dir: "desc" }], sortOrder: 10 },
    { key: "launchBoard", name: pick(locale, "Launch Board", "发布看板"), targetEntityType: "task", icon: "Layers", color: "blue", displayMode: "board", groupByField: "status", filter: { spaceKey: "release", taskFilter: { viewMode: "board", boardGroup: "status", status: "open", projectKey: "launch" } }, sortRules: [{ field: "priority", dir: "asc" }], sortOrder: 20 },
    { key: "todayOverdue", name: pick(locale, "Today & Overdue", "今日与逾期"), targetEntityType: "task", icon: "CalendarDays", color: "amber", displayMode: "table", filter: { taskFilter: { viewMode: "list", group: "today", status: "open" } }, sortOrder: 30 },
    { key: "readingQueue", name: pick(locale, "Reading Queue", "阅读队列"), targetEntityType: "document", icon: "BookOpen", color: "indigo", displayMode: "table", filter: { kind: "clip", spaceKey: "inbox", sortBy: "createdAt", sortDir: "desc" }, sortOrder: 40 },
    { key: "projectsTable", name: pick(locale, "Projects Table", "项目表格"), targetEntityType: "project", icon: "FolderKanban", color: "violet", displayMode: "table", filter: {}, visibleColumns: ["name", "status", "targetDate"], sortRules: [{ field: "targetDate", dir: "asc" }], sortOrder: 50 },
    { key: "experimentsBoard", name: pick(locale, "Experiments Board", "实验看板"), targetEntityType: "custom:experiment", icon: "Zap", color: "rose", displayMode: "board", groupByField: "status", filter: { propertyFilter: { status: "running" } }, sortOrder: 60 },
  ];
}

function contextPacks(locale: DatasetLocale): readonly DatasetContextPackSpec[] {
  return [
    { key: "archSecurity", slug: "architecture-security", name: pick(locale, "Architecture & Security", "架构与安全"), description: pick(locale, "Core architecture RFCs, pinned scope docs, open tasks and recent review comments.", "核心架构 RFC、置顶 scope 文档、开放任务与近期评审评论。"), maxTokens: 12000, rules: { spaceKeys: ["research", "rfcs"], tags: ["architecture", "security"], pinnedDocKeys: ["hero", "rfcScope"], summaryObjectKeys: ["exp2"], includeLinkHops: 1, includeOpenTasks: true, includeRecentComments: true } },
    { key: "launchWarRoom", slug: "launch-war-room", name: pick(locale, "Launch War Room", "发布作战室"), description: pick(locale, "Launch plan, release notes, open launch tasks and live project context.", "发布计划、发布说明、开放发布任务与实时项目上下文。"), maxTokens: 10000, rules: { projectKeys: ["launch"], spaceKeys: ["release"], tags: ["launch", "release"], pinnedDocKeys: ["launchPlan", "releaseNotes"], includeLinkHops: 1, includeOpenTasks: true, includeRecentComments: true } },
    { key: "productResearch", slug: "product-research", name: pick(locale, "Product Research", "产品研究"), description: pick(locale, "Positioning, interviews, pricing and customer feedback objects.", "定位、访谈、定价与客户反馈对象。"), maxTokens: 9000, rules: { spaceKeys: ["product", "feedback", "reading"], pinnedDocKeys: ["positioning", "interviewNotes"], tags: ["product", "research", "feedback", "reading"], includeLinkHops: 1, includeOpenTasks: false, includeRecentComments: true } },
  ];
}

function publicSites(locale: DatasetLocale): readonly DatasetPublicSiteSpec[] {
  return [
    { key: "archGarden", slug: "inkade-architecture-garden", title: pick(locale, "Inkade Architecture Garden", "Inkade 架构花园"), subtitle: pick(locale, "Public RFC excerpts on scope pushdown, open objects and audit ledgers.", "关于 Scope 下推、开放对象与审计账本的公开 RFC 摘录。"), sourceType: "space", sourceKey: "rfcs", exposedFields: ["status", "owner", "topics"], enableRss: true },
    { key: "designHandbook", slug: "calm-design-handbook", title: pick(locale, "Inkade Calm Design Handbook", "Inkade 平静设计手册"), subtitle: pick(locale, "Lessons from the calm UI principles and accessibility audit.", "平静 UI 原则与无障碍审计经验。"), sourceType: "space", sourceKey: "design", exposedFields: ["status", "owner", "topics"], enableRss: true },
    { key: "readingDigest", slug: "reading-queue-digest", title: pick(locale, "Reading Queue Digest", "阅读队列摘要"), subtitle: pick(locale, "A public digest view of saved reading clips.", "已保存阅读剪藏的公开摘要视图。"), sourceType: "saved_view", sourceKey: "readingQueue", exposedFields: [], enableRss: true },
  ];
}

function tokens(locale: DatasetLocale): readonly DatasetTokenSpec[] {
  return [
    { key: "designWriter", name: pick(locale, "Cursor · Design System Writer", "Cursor · 设计系统写作者"), scope: { permission: "write", spaceKeys: ["design"], includeDescendants: true, tagAllowlist: ["design", "ux", "a11y", "tokens"], allowedEntityTypes: ["document", "outline_node", "entity_comment", "task"], denyHardDelete: true } },
    { key: "launchEditor", name: pick(locale, "Claude Code · Launch Editor", "Claude Code · 发布编辑"), scope: { permission: "write", spaceKeys: ["release", "projects", "research"], includeDescendants: true, allowedTrustTiers: ["owner_authored", "agent_authored"], denyHardDelete: true } },
    { key: "publicReader", name: pick(locale, "Reader · Public Research", "阅读器 · 公开研究"), scope: { permission: "read", spaceIds: "*", includeDescendants: true, tagAllowlist: ["research", "architecture", "agents", "security"], denyHardDelete: true } },
    { key: "ingestBot", name: pick(locale, "Automation · Ingest Bot", "自动化 · 采集机器人"), scope: { permission: "append", spaceKeys: ["inbox", "reading"], includeDescendants: true, allowedEntityTypes: ["document", "entity_comment", "outline_node"], tagAllowlist: ["inbox", "rss", "reading", "automation"], denyHardDelete: true } },
    { key: "expiredCi", name: pick(locale, "Old CI Token (expired)", "旧 CI 令牌（已过期）"), scope: { permission: "read", spaceIds: "*", includeDescendants: true, denyHardDelete: true }, expired: true },
  ];
}

function scopeRules(locale: DatasetLocale): readonly DatasetScopeRuleSpec[] {
  return [
    { key: "gitRemote", matchType: "git_remote", pattern: "https://github.com/saywhy-dev/inkade.git", writableSpaceKeys: ["rfcs", "release", "design"], readonlySpaceKeys: ["research", "projects", "daily"], defaultInboxSpaceKey: "inbox", defaultResearchSpaceKey: "research", extraInstructions: pick(locale, "Follow AGENTS.md. Never edit daily notes without asking.", "遵守 AGENTS.md；未经询问不要改动每日笔记。"), priority: 10 },
    { key: "repoName", matchType: "repo_name", pattern: "inkade-mobile", writableSpaceKeys: ["mobile"], readonlySpaceKeys: ["research", "projects"], defaultInboxSpaceKey: "inbox", defaultResearchSpaceKey: "research", priority: 5 },
    { key: "docsGlob", matchType: "path_glob", pattern: "**/docs/**", writableSpaceKeys: ["rfcs"], readonlySpaceKeys: ["research", "projects"], priority: 1 },
  ];
}

function webhooks(locale: DatasetLocale): readonly DatasetWebhookSpec[] {
  return [
    { key: "clipperFallback", name: pick(locale, "Web Clipper Fallback", "网页剪藏回退入口"), targetSpaceKey: "inbox", defaultKind: "clip", tags: ["clipper", "inbox"], ingest: { title: pick(locale, "Webhook Capture · Server-Side Scope Notes", "Webhook 采集 · 服务端作用域笔记"), contentMarkdown: pick(locale, "# Webhook Capture\n\nIngested through the public webhook token with tag and space scope enforcement.\n", "# Webhook 采集\n\n通过公开 webhook 令牌注入，并应用标签与空间作用域。\n"), tags: ["clipper", "inbox", "webhook"], sourceMeta: { origin: "webhook-sample" } } },
    { key: "digestBot", name: pick(locale, "Automation Digest Ingest", "自动化摘要采集"), targetSpaceKey: "reading", defaultKind: "clip", tags: ["automation", "reading"], ingest: { title: pick(locale, "Automation Digest · Weekly 2026-W51", "自动化摘要 · 2026-W51 周报"), contentMarkdown: pick(locale, "# Weekly Automation Digest\n\nThree captured links and two open tasks were summarized automatically.\n", "# 每周自动化摘要\n\n自动汇总了三条采集链接与两个开放任务。\n"), tags: ["automation", "reading", "digest"], sourceMeta: { origin: "automation" } } },
  ];
}

function importNotes(locale: DatasetLocale): readonly DatasetImportNoteSpec[] {
  return [
    { path: "Notes/Imported Vault · Permission Checklist.md", title: pick(locale, "Imported Vault · Permission Checklist", "导入笔记 · 权限检查清单"), contentMarkdown: pick(locale, "# Imported Vault · Permission Checklist\n\n- [x] Token scope validated server-side\n- [x] Hard delete denied by default\n- [ ] Review [[Imported Vault · Agent Onboarding]]\n", "# 导入笔记 · 权限检查清单\n\n- [x] 令牌作用域在服务端校验\n- [x] 默认拒绝硬删除\n- [ ] 复核 [[导入笔记 · Agent 接入]]\n") },
    { path: "Notes/Imported Vault · Agent Onboarding.md", title: pick(locale, "Imported Vault · Agent Onboarding", "导入笔记 · Agent 接入"), contentMarkdown: pick(locale, "# Imported Vault · Agent Onboarding\n\nConnect an agent through `/mcp` with a scoped bearer token. See [[Imported Vault · Permission Checklist]].\n", "# 导入笔记 · Agent 接入\n\n通过 `/mcp` 与受限 Bearer 令牌接入 Agent。参见 [[导入笔记 · 权限检查清单]]。\n") },
  ];
}

function pdf(locale: DatasetLocale): DatasetPdfSpec {
  return { key: "threatModel", spaceKey: "research", title: pick(locale, "Inkade Threat Model (PDF)", "Inkade 威胁模型（PDF）"), tags: ["security", "pdf", "threat-model"], lines: [pick(locale, "Inkade Threat Model - Confidential Draft", "Inkade 威胁模型 - 机密草稿"), pick(locale, "Scope pushdown protects all read surfaces.", "Scope 下推保护所有读接口。")] };
}

function tagMeta(locale: DatasetLocale): Readonly<Record<string, { readonly displayName?: string; readonly color?: string; readonly icon?: string; readonly description?: string }>> {
  const zh = locale === "zh-CN";
  const entries: Array<[string, string, string, string, string, string]> = [
    ["security", "Security", "安全", "rose", "shield", "Security boundaries, token scope and audits."],
    ["architecture", "Architecture", "架构", "indigo", "layers", "System architecture decisions and RFCs."],
    ["agents", "Agents", "Agent", "emerald", "bot", "Autonomous coding agent workflows."],
    ["sql", "SQL", "SQL", "blue", "database", "SQLite queries and storage."],
    ["tokens", "Tokens", "令牌", "amber", "key", "Scoped API tokens."],
    ["mcp", "MCP", "MCP", "violet", "plug", "Model Context Protocol endpoints."],
    ["sync", "Sync", "同步", "teal", "refresh-cw", "Sync V3 and offline replication."],
    ["mobile", "Mobile", "移动端", "violet", "smartphone", "Android and iOS clients."],
    ["offline", "Offline", "离线", "slate", "wifi-off", "Offline-first capabilities."],
    ["release", "Release", "发布", "blue", "rocket", "Release engineering and changelogs."],
    ["launch", "Launch", "发布活动", "amber", "megaphone", "v1.0 launch planning."],
    ["docs", "Docs", "文档", "teal", "file-text", "Documentation and guides."],
    ["design", "Design", "设计", "pink", "palette", "Design system and visual craft."],
    ["ux", "UX", "体验", "violet", "sparkles", "Interaction and UX."],
    ["a11y", "Accessibility", "无障碍", "teal", "accessibility", "Accessibility and contrast."],
    ["research", "Research", "研究", "orange", "search", "Research notes and synthesis."],
    ["product", "Product", "产品", "amber", "package", "Product strategy."],
    ["pricing", "Pricing", "定价", "emerald", "tag", "Pricing experiments."],
    ["strategy", "Strategy", "战略", "indigo", "compass", "Positioning and strategy."],
    ["reading", "Reading", "阅读", "indigo", "book-open", "Reading list and clips."],
    ["context", "Context", "上下文", "emerald", "box", "Context packs for prompts."],
    ["qa", "QA", "QA", "rose", "check-circle", "Quality assurance."],
    ["testing", "Testing", "测试", "blue", "flask-conical", "Testing and verification."],
    ["experiment", "Experiment", "实验", "rose", "zap", "Product and platform experiments."],
    ["feedback", "Feedback", "反馈", "orange", "message-square", "Customer feedback."],
    ["imported", "Imported", "导入", "slate", "download", "Imported from external vaults."],
    ["vault", "Vault", "Vault", "slate", "archive", "Imported vault notes."],
    ["pdf", "PDF", "PDF", "rose", "file-text", "PDF assets."],
    ["benchmark", "Benchmark", "基准", "blue", "gauge", "Benchmarks and performance."],
    ["roadmap", "Roadmap", "路线图", "amber", "map", "Roadmaps and plans."],
  ];
  const out: Record<string, { readonly displayName?: string; readonly color?: string; readonly icon?: string; readonly description?: string }> = {};
  for (const [key, en, zhName, color, icon, desc] of entries) {
    out[key] = { displayName: pick(locale, en, zhName), color, icon, description: desc };
  }
  void zh;
  return out;
}

export function buildRichExtrasPart(locale: DatasetLocale): RichExtrasPart {
  return {
    artifacts: artifacts(locale), attachments: attachments(locale), objectTypes: objectTypes(locale), objects: objects(locale),
    links: links(), comments: comments(locale), threads: threads(locale),
    bridgeSessions: [
      { harnessName: "cursor", adeKind: "cursor", externalThreadId: "cursor_context_pack_draft_09", capabilities: { wake: true, nudge: true, monitor: true }, workspacePath: "/Users/euanguo/Documents/projects/personal/inkade", pid: 41234 },
      { harnessName: "antigravity", adeKind: "antigravity", externalThreadId: "antigravity_link_hop_experiment_14", capabilities: { wake: true, nudge: false, monitor: true }, workspacePath: null, pid: null },
      { harnessName: "opencode", adeKind: "opencode", externalThreadId: "opencode_docs_sync_15", capabilities: { wake: false, nudge: true, monitor: true }, workspacePath: null, pid: null },
    ],
    templates: templates(locale), savedViews: savedViews(locale), contextPacks: contextPacks(locale), publicSites: publicSites(locale),
    tokens: tokens(locale), scopeRules: scopeRules(locale), webhooks: webhooks(locale), importNotes: importNotes(locale), pdf: pdf(locale), tagMeta: tagMeta(locale),
  };
}

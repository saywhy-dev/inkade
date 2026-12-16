# Inkade 真实世界可用性重塑与全产品体验收敛 — 总施工计划（v1.1 AUDITED-AND-HARDENED）

> **文档状态**：已按用户 5 项拍板、补充竞品痛点调研，以及 历史线程（`pi · deepseek-v4.1-flash-free · max`）对抗性源码查漏补缺审计完成 **v1.1 加固**，**待最终确认后启动 Wave 0 → Wave 1**（当前零业务代码改动）。  
> **实施工作区**：`inkade-worktrees/real-world-ux-redesign`（分支 `feat/real-world-ux-redesign`，原切自 `main@e18b5b27`）  
> **上游基线告警（Wave 0 必做）**：当前分支已落后 `main` **5 个提交（78 个文件，+2961/-1438 行）**，直接触及 `scope-pushdown.ts`、`task-query-spec.ts`、Desktop mirror scheduler、Web/SDK mutation helpers（33 文件）与 `entity-link.repo.ts`。**Wave 1 动工前必须先在 Wave 0 完成 `rebase main` 并重跑 `check:static` + `typecheck`**。  
> **核心北极星**：不堆“看起来像平台”的虚荣功能，打造一个**第 1 天 0 摩擦上手、第 90 天离不开、真的有人用且好用**的个人/通用知识与执行空间。

---

## 0. 不可妥协的红线、已锁定决策与显式最小增量边界

### 0.1 五条硬红线

1. **底层能力 100% 保留零删减**：不删除 `packages/core`、`packages/db`（62 表 + FTS5）、`packages/sync-engine`（Sync V2 + TLA+ 契约）、6 口 SQL Scope Pushdown、MCP 38 工具以及 `apps/server` 的 Task / Focus / Briefing / Ask / Project / Revision / Health / Mirror 等全部底层能力。后端/Core 仅允许做 **第 0.3 节明列的最小增量契约修补**。
2. **仅做前端心智、交互、渐进披露与信息架构重塑**：清理不再挂载的前端孤立文件与死导出，同步更新路由、快捷键、测试、E2E、i18n 双语词典与 `wiring-manifest.json`，严守 `check:knip`、`check:i18n`、`check:production-wiring`、`check:code-health` 与全量 `lint` 绿灯。
3. **绝对诚实原则（Zero Fake UI）**：任何前端暴露的控件都必须背后有真实行为——严禁保留插 `<details>` 占位文本的移动端“假语音”、无调度器永不响的“假 Push 提醒”、服务端照常过期的“假暂停倒计时”、未配置却可点报错的 AI 按钮、不可解析却冒充深链的 URI、或用 `local-ngram-128` 哈希冒充的“语义相关”。
4. **底层存 Markdown / Outline 稳定节点，表面服从人类直觉**：严禁破坏 `outline` 的 `nodeId` 稳定性与 `daily.append` 跨端链路（后端明确禁止 Markdown 覆盖 Outline）；严禁破坏 Control UI 10 皮肤 / 5 图标包 / L1 CSS Token 隔离 / Clipper Runtime Split / Mobile `dist-mobile-editor` SHA-256 契约。
5. **默认冻结健康模块，拒绝过度重构**：已核验扎实健康的 11 个模块（见第 2.3 节）默认只读冻结，仅放行第 0.3 节列明的最小增量豁免口。

### 0.2 已拍板的 5 项关键决策与源码级校准（含 v1.1 纠偏）

| # | 议题 | 锁定决策 | 源码级校准细则（v1.1 已消解全部 P0 冲突） |
| :--- | :--- | :--- | :--- |
| **D1** | **定时简报（Briefings）** | **保留，简化为 3 个一键预设** | 移出 `Threads` 弹窗改为独立轻入口（设置 + `⌘K` + Daily `⋯`），折叠 15+ 高级字段。**v1.1 纠偏**：后端 `rag-runner.ts` 已自带 `buildOfflineBriefingMarkdown` 纯数据降级，无需重写 fallback；真正触发 `briefing_failed` 的是定时调度 fail-closed 权限/Token 校验失败（**不得静默吞掉**，改为给出一键修复入口）；源码当前仅 2 个预设，**须同步在 `BRIEFING_PRESET_IDS` + 模板 + 双语 i18n 补齐第 3 个预设**。 |
| **D2** | **对话 AI（Ask）** | **彻底删除 Web 前端内置 Ask，交棒外部 MCP / AI 客户端** | 保留后端 `/api/v1/ai/ask` 与 `AskService`；按 **P0-8 完整清理清单**移除 Web `/ask`、RightRail Ask 槽、快捷键 `$mod+Shift+j`、`workspace-shell-store` 状态、`katex-css.test.tsx` 及 3 个 E2E 旧断言（`inkade://ask` 在 core/mobile 统一映射到搜索页避免断链）。**v1.1 纠偏**：因持久 ContextPack 写入被 `assertAdminPrincipal` 锁死，**新增 fail-closed 临时渲染导出接口 `POST /api/v1/context-packs/render-adhoc`**（复走 6 口 Scope Pushdown 与服务端 `countBpeTokens`，受限运行时诚实标注“估算”），让普通用户在 Library/Highlights/文档菜单零门槛一键复制带闭卷 Prompt 模板 + 预算/截断摘要的上下文；持久 Pack URI 诚实标为“复制 MCP Pack URI”（或同步接入 `deep-link.ts` 的 `pack` host）。 |
| **D3** | **Tasks 待办中心** | **保留全部字段与三模式番茄钟，用分层渐进披露降噪** | 底层已实现 Checkbox 与 `WorkflowState` 完成态双向联动；列表与快速添加默认清爽 4 要素，详情抽屉将未填高级字段、工作流、里程碑、属性、AI 委派与三模式番茄钟收进紧凑折叠组/顶栏芯片，100% 保留全部专业能力。 |
| **D4** | **Daily 今日页** | **支持「大纲 / 普通文档」双模式，移除看板与常驻 Agent 控制台** | **v1.1 纠偏（不是纯 CSS 换肤）**：底层继续 100% 存为稳定 `nodeId` 的 `outline`，将 `document` 模式定义为**同一 Outline 底层上的「文档流行为预设」**：更新 `dailyViewModeSchema`（`outline \| document \| tasks`，移除 `kanban`）、路由 search 与 Header；明确文档模式行为契约（顶层自然段落化、隐藏常规圆点与导轨线、保留已有嵌套子块温和缩进、跨节点复制默认输出干净 Markdown、悬停边缘才显句柄），并在 Wave 3 当波同步 `verify:mobile-editor` + `sync:web-dist`。 |
| **D5** | **移动端长按假语音** | **先撤掉假语音长按入口** | **v1.1 提速至 Wave 1 执行**（Zero Fake UI 红线 + 小改动高收益）：立即移除 `apps/mobile` 跳 `capture?voice=1` 并插 `<details>` 占位文本的假路径；保留服务端 `ingestAudio` 与 Web 端真录音器（`useVoiceRecorder.ts`）。 |

### 0.3 明确批准的后端 / Core 最小增量清单（冻结模块的唯一豁免口）

为避免“绝对不改后端”与真实产品契约自相矛盾，以下 **6 项最小增量**经审计确认为必要且零破坏（严禁超出此清单扩散改动）：
1. **中文项目 `keyPrefix` 自动去重兜底**（`apps/server/src/services/project-helpers.ts`）。
2. **Task 提醒原子领取端点**（`POST /api/v1/task-reminders/claim-due`，单条 `UPDATE ... WHERE fired_at IS NULL RETURNING *` 解决多标签页并发重弹，零新表，不破 `check:persisted-shape`；配 24h 补响窗与 Desktop `dispatchDesktopNotification` / Web `Notification` 接线）。
3. **ContextPack 任意选区即时渲染导出端点**（`POST /api/v1/context-packs/render-adhoc`，复走 6 口 Scope Pushdown 与服务端 BPE 计数，不放宽持久 Pack 的 admin 写权限）。
4. **Briefings 第 3 个预设枚举与模板**（`packages/core/src/types/briefing.ts` + i18n 双语词典）。
5. **Core 偏好枚举最小扩展**（`packages/core/src/preferences.ts`：`PRIMARY_NAV_ITEM_IDS` 加入 `"projects"` 并同步 `.max()`；`dailyViewModeSchema` 替换为 `["outline", "document", "tasks"]`）。
6. **生产接线清单同步**（任何新增服务端函数/服务同步登记 `scripts/wiring-manifest.json` 满足 `check:production-wiring`）。

---

## 1. 全行业 2025–2026 同类产品真实用户吐槽与痛点总账

基于两轮 `ego-browser` 实读 + Exa 全文核验（覆盖 HN、Reddit、GitHub Discussions、Joplin Discourse、OutlinerSoftware、Pydantic、Ink & Switch、Moment、Steph Ango、中文 Flomo/思源用户社区），提炼出 **8 条跨产品反复重演的真实留存杀手**：

| 编号 | 痛点规律 | 2025–2026 真实社区实证来源 | 对 Inkade 的直接映射 |
| :--- | :--- | :--- | :--- |
| **P1** | **组织税 & 学习曲线即劝退** | `r/ObsidianMD` 509赞《别再把库当维基百科》、`r/TanaInc` 68赞《Frustrated Tana Believer》、Steph Ango《How I use Obsidian》 | 冷启动术语轰炸（`Scoped MCP / Hybrid RAG / Epoch`）、新建项目 8 字段重表单、Tasks 30+ 字段首屏全摊开。 |
| **P2** | **积压负罪感 & 假提醒毁掉日常执行** | `HN` 1402赞《todo.txt》、`r/productivity` 138赞退坑帖、`r/Akiflow` 提醒 dealbreaker、`r/todoist` 121评（耗时不绑时刻/循环任务） | Daily 塞 6 种身份、Inbox 混装 8 类告警、**Inkade 的 Tasks `push` 提醒只写 DB 永不响（A5）**；而 Inkade 循环任务同事务新实例 & `durationMin` 则是暗藏优势。 |
| **P3** | **多 Agent 事中微审批 = 监督疲劳 + 橡皮图章** | Pydantic《The Human-in-the-Loop is Tired》(HN 318赞)、`r/ClaudeAI`《Six agents running / Bottleself》、`HN`《Multiagent coding》(2026-11)、`r/ExperiencedDevs` 69评 | `AdeThreadBinding` 渗透 69 文件/8 槽位，详情丢弃 4000 字 `context`，仅凭 2 行截断 diff 盲批，且悬停暂停倒计时是假暂停。 |
| **P4** | **AI 改长文如“隐形墨水”，行级源码 Diff 是散文灾难** | David Herse《Our Tools Weren't Built for This》(2026-02)、Outline `#12195`(2026-05)、Ink & Switch《Patchwork》、Moment Devlog | Inkade 把代码级 `DiffViewer` 塞进 336px 窄侧栏、写死只能 `vN vs 当前`、三套 Diff 引擎割裂、逐块 cherry-pick 是死代码。 |
| **P5** | **“思考在文档、执行在任务”分裂 + Space/Project 混战** | `r/ObsidianMD`《Obsidian + Things 3 Workflow》(2026-05)、`r/Notion`《Projects vs Areas》(2026-01)、`r/thingsapp`《Workspace vs Project》 | Space 与 Project 重复复制 Guidance/Schema/Tasks；Project 有重骨架却无活体主文档、无关联文档列表、任务不可点、里程碑 0 绑定 UI、中文名 PRJ 必撞车。 |
| **P6** | **捕获无回流 = 数字墓地；加载慢 & 数据锁死 = 信任崩塌** | `r/AI_Agents` 73赞《6个月后还活着的第二大脑》、Ankur Sethi《Resurfacing》、Flomo 331万字退坑实录(2026-07)、`HN` Joplin UUID 讨论、Joplin Discourse 同步恐吓帖 | `⌘K` 被设置项抢占首位、`local-ngram-128` 冒充语义相关、全库 Graph >200 节点变毛球；同时 **Desktop 本地 Markdown 镜像逃生舱**和 **Health Audit** 藏得太深，导入回滚缺确认（A4）。 |
| **P7** | **二流内置 AI 聊天无人买单，MCP 协议/格式痛点巨大** | `r/ObsidianMD` 85评《Talk to your vault》、`r/Notion`《Notion AI vs Claude MCP》、思源 MCP `#13795`（私有 `.sy` 难改 + 100+ 工具爆 Token + Schema 报错） | 彻底砍掉前端弱鸡 Ask 聊天壳，转而把 **ContextPack 临时一键渲染复制 + 清晰 MCP 接入向导** 做成零门槛王牌。 |
| **P8** | **静默失败、双端能力落差与“越做越重”逼走老用户** | `r/CraftDocs` 58评《Where has Craft Gone?》、`r/readwise` 59赞/22赞、`OutlinerSoftware` 静默剪藏失败、`r/selfhosted` 179评（Anytype/SiYuan 移动断层） | 移动端假语音占位、移动端冲突页缺合并/副本引导（A8）、Clipper 未配 AI 按钮可点报错（A9）、Saved Views 触屏无法删（A10）、导入截断 80 条无提示（A3）。 |

---

## 2. 全产品改造边界终审总表（动什么 · 补什么 · 冻结什么）

### 2.1 核心主轴改造清单（10 模块，已按 v1.1 源码查漏加固）

1. **AI 线程与审批大瘦身**：14 处 `useInkadeThreadBindings` 收敛为单一按需 Provider；废假暂停倒计时与到期静默失效的 `Adjust`；`ApprovalCard` 展示完整 `context` + `activity.detail` + 跳转宿主 ADE，并收敛到不可逆高危边界与显式详情；移除 `DailyPendingAdeSection` 与 `SpaceCollaborationTab` 重复镜像；`/threads` 退居次级「AI 活动与批次账本」。
2. **Briefings 简化与独立化**：拆出 `Threads` 弹窗，提供 **3 个一键预设**（同步扩 `BRIEFING_PRESET_IDS` + 模板 + i18n）+ 高级折叠；复用现有 `buildOfflineBriefingMarkdown` 无 LLM 纯数据降级，保留 fail-closed 权限/Token 失败显式报错并提供一键修复。
3. **Inbox 河道化分治**：拆离系统故障/同步冲突（移交顶部单通道状态条与同步/活动账本）与人类待分拣流（剪藏待归档 / 批注回复 / 待审 AI 修订批次 + 一键清理陈旧剪藏）。
4. **主画布「版本历史 & 语义 Diff」统一（双引擎分界明确）**：废除 336px 侧栏塞 Diff 与 `AutoMergeReviewBanner` 手写 diff；主画布统一提供左侧任意 `vA vs vB`（接通后端 `fromVersion/toVersion`）与 AI 批次时间轴 + 右侧章节变动 Minibar；**Article / Clip** 渲染 Prose-first 排版态词级高亮与悬停看删文并真正接通单块 cherry-pick 写回（含乐观锁）；**Outline** 展示统一时间轴与节点变更视图，走 `restoreOutlineRevisionSnapshot` 整版快照恢复（严禁 Markdown 覆盖 Outline；节点级单块 `OutlineBatchOperation` 恢复不伪装成 Markdown 写回，如需另立独立子项）；冻结 `ConflictResolutionDrawer` 四动作状态机不动，仅共享 Diff 展示壳。
5. **Projects 与 Space 概念正位与融合**：先将 `TasksView` 拆出 headless `TasksViewBody`（支持锁定 `projectFilter/spaceFilter`、显式 `WidthScope: "split-pane"`、禁写全局 Tasks 偏好）再嵌入 `ProjectDetailView`，避免双 `WorkspaceLayout` 与 `no-canvas-width-on-split` 报错；`/projects/$projectId` 补 `validateSearch`；`EntityLinks` 关联文档**严格以 `project` 为 `srcType/srcId`、`document` 为 `dstType/dstId`**（确保删项目级联清理、沿用 `relates_to`/`governs` 不动枚举）；废 8 字段重弹窗改单行极速新建并修中文 `"PRJ"` 撞车与跨 Space 报错；接入 `milestoneId` 绑定 UI；`PRIMARY_NAV_ITEM_IDS` 加入 `"projects"` 并**删除 `SidebarPrimaryNavSection` 硬编码 `PROJECTS_NAV_SPEC` 防重复渲染**；抽离共享 `GuidanceAttestationPanel` 并消除 SpaceHub 双顶栏。
6. **Ask AI 前端完整移除 + ContextPack 零门槛升级**：按 P0-8 全量清零清单移除 Web `/ask`、RightRail Ask、快捷键、store、测试与 E2E 旧断言（保留后端 Ask API，`inkade://ask` 映射指向检索页）；新增 fail-closed `POST /api/v1/context-packs/render-adhoc` 供普通用户在 Library / Highlights 批量条与文档菜单一键复制带闭卷 Prompt 模板 + 预算/截断摘要的上下文。
7. **Daily 回归「今日一页」+ 前端双视图（行为预设）**：保留底层 `outline` 零破坏，扩展 `dailyViewModeSchema` 为 `outline | document | tasks`（移除 `kanban`），落地「大纲视图 ↔ 文档流视图」完整行为预设；移除看板、常驻 Agent 控制台、随机抽卡与 `Display`/`⋯` 双轨开关；顶部精简今日焦点 + 温和昨日结转条。
8. **Tasks 分层渐进披露（100% 保留全部字段与三模式番茄钟）**：列表与快速添加默认清爽 4 要素；详情抽屉折叠未填高级字段与番茄计时器芯片；修 `TasksHeaderBar` `+` 按钮死 prop；统一文章内 `- [ ]` 与活体 `inkade-task` 的清晰升格心智。
9. **冷启动去黑话 + `⌘K` 分组 + 诚实回流 + Graph 限流 + 跨端诚实**：重写 `OnboardingGuideCard` 清零黑话并前置 Desktop 本地 Markdown 镜像与原生文件夹选择器；`⌘K` 按实体分组且设置/命令退居 `>`/`/` 后；`local-ngram-128` 诚实标为关键词/双链关联并前置文档底部；Graph 默认限当前 Space/90 天/200 节点；Highlights 补「一键转任务」；Health Audit 升一级轻入口；Clipper Popup 收敛为 1 键极简默认态；Document Header 去噪并清理 Settings 轻弹窗底跳全屏按钮。

### 2.2 补盲改造清单（A1–A10，已按 v1.1 校准波次与方案）

| 编号 | 模块 | 源码实锤问题 | 归入波次 | 具体改法（v1.1 加固版） |
| :--- | :--- | :--- | :---: | :--- |
| **A5** | **Tasks · 提醒推送** | `TaskDetailTrackingSection.tsx:133-145` 暴露 `in_app`/`push` 但全仓零调度器/通知消费，且 `markReminderFired` 非原子。 | **Wave 1** | 后端新增原子领取端点 `POST /api/v1/task-reminders/claim-due`（`WHERE fired_at IS NULL RETURNING`），定义 24h 补响窗并明示规则；前端 `BroadcastChannel` 防重 + 接通 Desktop `dispatchDesktopNotification` / Web `Notification` / Toast；立即下架假 `push` 选项（保留 DB 列）。 |
| **A4** | **导入迁移 · 回滚确认** | `BackupImportTab.tsx:109-127` 导入回滚无二次确认直接 `force:true` 强删。 | **Wave 1** | 接入标准 `ConfirmActionDialog`，明确展示将撤销的文档数与影响范围。 |
| **A3** | **导入迁移 · 截断提示** | `BackupImportPreviewPanel.tsx:104-124` 硬截断前 80 条无任何提示。 | **Wave 1** | 表格底部显式展示「仅预览前 80 条 / 共 N 条」并提供「展开全部/分页」。 |
| **A7** | **Tasks · 子任务行内闭环** | `TaskDetailSubtasksSection.tsx:28-65` 行内无法重命名或删除子任务。 | **Wave 3** | 子任务行尾补轻量操作菜单（重命名 / 删除）。 |
| **A6** | **Tasks · 外部日历透明化** | `CalendarSubscriptionsPopover.tsx:56-75` 未显示 `lastSyncedAt` 与只读快照说明。 | **Wave 3** | 每条 ICS 订阅行清晰展示「只读快照 · 上次刷新时间」。 |
| **A10** | **Saved Views · 触屏删除** | `TasksSavedViewsControl.tsx:85-95` 删除按钮 hover-only 且无确认。 | **Wave 3** | 改为低对比常显/行内菜单触发 + 二次确认（或 5s Undo Toast）。 |
| **A1** | **设置搜索 · 移动端空跳** | `descriptors.ts:162` 的 `shell-style` 在移动端隐藏，搜索命中后 2 秒消失。 | **Wave 4** | 移动端搜索目录过滤桌面专属项，或在设置页渲染“仅桌面端可用”说明行。 |
| **A2** | **Account 设置 · 错误态** | `AccountSettings.tsx:180-243` 在 `whoami` 失败时无错误态/重试。 | **Wave 4** | 补齐 `ViewLoadErrorCard` + 一键重试。 |
| **A8** | **Mobile · 冲突处理引导** | `ConflictResolutionSheet.tsx:96-159` 仅二选一，且 Web 对 Outline 本身也禁副本。 | **Wave 4** | Article 冲突提供副本保护或明确去 Web 合并入口；Outline 冲突只给“复杂结构建议在 Web 主画布处理”明确引导，绝不做假副本承诺。 |
| **A9** | **Clipper · AI 按钮防呆** | `PopupClipForm.tsx:233-242` 在 `!aiReady` 时仍可点报错。 | **Wave 4** | `disabled={!aiReady \|\| ...}` + Tooltip 指引配置入口；同时保证不向 injected content script 引入 `cl100k_base` 或重图标包。 |

### 2.3 默认「冻结不动」的 11 个健康模块（仅放行 §0.3 显式豁免口）

1. **全套底层引擎与存储契约**（默认只读；仅放行 §0.3 列明的 6 项最小增量）。
2. **外观、10 套 Control UI 皮肤与 5 套语义图标包**（`packages/ui/src/{control-ui,appearance,icons,vendor/skins}`）。
3. **编辑器核心输入体验、智能粘贴与 CJK IME 防护**（`smart-paste.ts`、`useComposerEditor.ts` 及 IME 守卫；Daily 文档模式仅作为独立视图行为预设，不改写 Article/Composer 核心 IME 守卫）。
4. **表格增强、Shiki 懒加载代码块与图片节点视图**（`table-actions.ts`、`TableEdgeRailButtons`、`code-block.ts`、`ImageNodeView`）。
5. **模板系统 CRUD、Liquid 编辑器与套用链路**。
6. **全库 ZIP 导出回执与回收站**（`BackupExportTab`、`TrashPage`）。
7. **Tasks Agenda 拖拽排时间块 & 循环任务事务级后端机制**（`TasksAgendaView`、`useAgendaDragDrop`、`recurrence.ts`）。
8. **Web Sync 状态胶囊、Guard 横幅与 `ConflictResolutionDrawer` 核心 4 动作状态机**（不重写 4 动作逻辑，仅允许共享 Diff 视图壳）。
9. **Clipper 一键配对连接守卫与正文抽取内核**（`clipper-ui-helpers.ts`、`useOptionsController.ts`、`packages/clipper-core`）。
10. **Mobile 本地 FTS5 混合搜索、Settings 深链与 Android Share Intent**（仅按 A8 与 D5 定向收敛，不破坏搜索/分享链路）。
11. **公开分享阅读页、标签管理中心、快捷键抽屉本体与 PresentationModal**。

---

## 3. Wave 0 + 4-Wave 分波施工路线图（每波独立闭环、绑定门禁、可原子提交）

### Wave 0 · 主干基线同步与 6 项最小契约锁定（动工前置闸门）

- **0A · 主干基线对齐**：在 `feat/real-world-ux-redesign` 上执行 `git rebase main`（吸纳 5 个新提交的 78 文件更新，重点复核 `scope-pushdown.ts`、`task-query-spec.ts`、Desktop mirror、mutation helpers 与 `entity-link.repo.ts`），确认依赖完备并跑通 `bun run check:static` + `bun run typecheck`。
- **0B · 锁定 §0.3 契约与测试骨架**：对齐 `DailyViewMode`、`PrimaryNavItemId`、`BRIEFING_PRESET_IDS`（3 预设）、`claim-due` 原子提醒接口、`render-adhoc` ContextPack 接口与 `wiring-manifest.json` 登记规范。
- **Wave 0 退出标准**：与 `main` 零滞后、基线 `check:static` + `typecheck` 全绿。

### Wave 1 · 止血（含 D5 假语音提前）、AI 线程瘦身、Briefings 独立与 Inbox 分治

- **1A · 确定性故障 + Zero Fake UI 止血**：
  - 修复中文项目名 `"PRJ"` 撞车（Web + 服务端自动去重兜底）、跨 Space 选项目报错、`TasksHeaderBar` `+` 死 prop；
  - 提前落地 **D5**（撤掉 Mobile 长按 `+` 插入 `<details>` 假语音占位路径，不留假能力过夜）；
  - 落地 **A5**（`claim-due` 原子领取 + 24h 补响窗 + `BroadcastChannel` 防重 + Desktop `dispatchDesktopNotification` / Web `Notification` / Toast 接线 + 下架假 `push`）、**A3**（导入 80 条截断提示 + 展开）、**A4**（导入回滚 `ConfirmActionDialog`）。
- **1B · AI 线程审批大瘦身 + Briefings 独立化**：
  - 全站 14 处 `useInkadeThreadBindings` 收敛为单一按需 Provider；
  - 废除假暂停倒计时与到期静默失效的 `Adjust`；`ApprovalCard` 展示完整 `context` + `activity.detail` + 跳转宿主 ADE，收敛至不可逆高危边界与显式详情；
  - 移除 `DailyPendingAdeSection` 与 `SpaceCollaborationTab` 重复镜像；`/threads` 退居次级「AI 活动与批次账本」；
  - `Briefings` 移出 `Threads` 弹窗，落地第 3 个一键预设 + 高级折叠，复用现有无 LLM 纯数据降级，保留 fail-closed 权限失败显式报错+一键修复入口。
- **1C · Inbox 河道化分治**：
  - 拆离系统告警/同步冲突（移交顶部单通道状态条与同步/活动账本）与人类待分拣流（剪藏待归档 / 批注回复 / 待审 AI 修订批次 + 一键清理陈旧剪藏）。
- **Wave 1 退出标准**：全站线程查询数下降 ≥ 70%、中文连建 3 个项目 100% 成功、提醒到点单次真响不重弹、导入回滚有确认、Mobile 零假语音；`check:static`（含 `check:production-wiring`/`check:i18n`/`check:knip`）+ `lint:changed` + `typecheck` + 相关单测全绿。

### Wave 2 · 主画布「版本历史 & 语义 Diff」统一（双引擎诚实分界）

- **2A · 容器与渲染统一**：
  - 废除 336px Inspector 窄栏塞 `<DiffViewer>`，改为轻量入口「打开版本与变更审查」；
  - 收敛 `DiffViewer`、`InlineTrackChangesViewer` 与 `AutoMergeReviewBanner` 的三套割裂渲染到统一主画布审查组件（不动冻结的 `ConflictResolutionDrawer` 四动作逻辑）。
- **2B · 主画布审查与双引擎写回**：
  - 左侧时间轴支持**任选任意两版本 `vA vs vB`**（接通后端已有 `fromVersion/toVersion`）并标出「人类快照 / AI 修订批次（含 `batchId` 与摘要）」；
  - **Article / Clip**：主画布渲染 Prose-first 排版态词级增删（悬停看删文，支持「修订标注 / 干净终稿 / 源码对比」三态切换），右侧章节变动 Minibar，真正接通 `onAcceptHunk` / `onRejectHunk` 实现单块 cherry-pick 写回（含 `expectedVersion` 乐观锁）及整批 `rollbackBatch`；
  - **Outline**：统一时间轴与节点变更视图，提供整版快照恢复（`restoreOutlineRevisionSnapshot`），严禁 Markdown 覆盖 Outline。
- **Wave 2 退出标准**：支持 `v3 vs v7` 任意对比、Article 单块挑回真实写回可撤销、Outline 清晰可读且安全走节点快照恢复、无 336px 横向滚动挤压；跑通 `check:static` + `lint:changed` + `typecheck` + `check-web-bundle-budget.ts` + Diff 单测与 Playwright E2E。

### Wave 3 · Project / Ask→ContextPack / Daily / Tasks 四大核心页面重塑

- **3A · Projects 轻量战役主页与 Space 正位**：
  - 抽离 headless `TasksViewBody`（固定 `projectFilter/spaceFilter`、`WidthScope: "split-pane"`、禁写全局 Tasks 偏好）后再嵌入 `ProjectDetailView`，给 `/projects/$projectId` 补 `validateSearch`；
  - 废 8 字段 `CreateProjectDialog` → 极速单行新建；`ProjectDetailView` 重塑为「顶部目标进度 + 内嵌活体项目主文档 + `EntityLinks` 关联文档（严守 `src=project, dst=document`、`relates_to/governs`）+ 可交互 `TasksViewBody`（支持按 Milestone 分组与绑定 `milestoneId`）」；高级设置收进项目设置抽屉；
  - 抽离共享 `GuidanceAttestationPanel`；`PRIMARY_NAV_ITEM_IDS` 加入 `"projects"` 并**删除 `SidebarPrimaryNavSection` 的 `PROJECTS_NAV_SPEC` 硬编码防双入口**，更新 `SidebarCustomizePopover` 与 `preferences.test.ts`；修复 SpaceHub 双顶栏。
- **3B · 完整移除 Web Ask 前端 + ContextPack 即时渲染升级**：
  - 按 P0-8 全量清单删除 `/ask`、RightRail Ask 槽、`$mod+Shift+j`、`workspace-shell-store` Ask 状态、`apps/web/src/components/ask/**`、`katex-css.test.tsx` 相关引用及更新 3 个 E2E 断言（保留后端 Ask API，`inkade://ask` 映射指向搜索）；
  - 落地 fail-closed `POST /api/v1/context-packs/render-adhoc`，在 Library 批量条、Highlights 批量条与文档菜单提供「一键复制/打包 ContextPack 给外部 AI」（带闭卷模板、Token 预算与截断摘要、以及诚实命名的 MCP Pack URI 复制）。
- **3C · Daily 回归「今日一页」+ 前端双视图（行为预设）**：
  - 底层保持 `outline` 零破坏；更新 `dailyViewModeSchema` 为 `outline | document | tasks`（移除 `kanban`），实现「大纲视图 ↔ 文档流视图」完整行为预设（回车/Tab/退格/跨节点复制/嵌套缩进/句柄显隐），移除看板、常驻 Agent 控制台、随机抽卡与重复开关；
  - **当波立即执行 `bun run verify:mobile-editor` + `bun run --cwd apps/mobile sync:web-dist`**（因触及共享 Outline 编辑器/CSS 契约）。
- **3D · Tasks 分层渐进披露 + 补盲 A6/A7/A10**：
  - 100% 保留全部字段与三模式番茄钟，列表/快速添加默认清爽 4 要素，详情抽屉折叠未填高级字段与紧凑番茄触发芯片；明晰 `- [ ]` 与活体 `inkade-task` 边界；
  - 落地 **A6**（ICS 只读 + 上次同步时间）、**A7**（子任务行内重命名/删除）、**A10**（Saved Views 触屏可删 + 确认/Undo）。
- **Wave 3 退出标准**：中文建项目零阻拦、Project 无双布局/无 `no-canvas-width-on-split` 违规、侧栏零重复 Projects、Web Ask 清理后 `check:knip` + `check:i18n` + 3 个 E2E 全绿、Daily 双视图行为一致且 Mobile Editor 资产同步绿灯、Tasks 全字段与番茄钟完整可达。

### Wave 4 · 日活留存闭环与全端诚实收口（冷启动 / ⌘K / 回流 / 跨端）

- **4A · 冷启动去黑话 & 桌面 Markdown 逃生舱前置**：
  - 重写 `OnboardingGuideCard` 与首启文案清零内部黑话，4 步习惯引导按真实动作自动完成；
  - 桌面端默认静默本地启动，前置 **Desktop 本地 Markdown 文件夹镜像**引导卡片并补原生文件夹选择器（基于 `main` 新提交 `756b7e15` 的镜像生命周期修复继续演进）。
- **4B · `⌘K` 分组检索 + 诚实回流 + Graph 限流 + 文档/设置收口 + A1/A2**：
  - `⌘K` 按实体分组（文档 / 任务 / 划线 / 项目），设置项与命令退居 `>`/`/` 前缀，永不压过文档命中；
  - `local-ngram-128` 诚实标为「相关笔记（关键词与双链关联）」并前置文档底部可见且解释命中原因；
  - `Highlights Feed` 补「一键转任务」；`Health Audit` 升 Library 一级轻入口；全库 `Graph` 默认限当前 Space/90 天/200 节点；
  - Document Header 去噪、统一 Space 单主修改位、清理 Settings 轻弹窗底跳全屏按钮；落地 **A1**（移动搜索过滤 `shell-style`）与 **A2**（Account `whoami` 错误态重试）。
- **4C · 跨端最终收口（Mobile A8 + Clipper 1 键默认态 & A9）**：
  - `apps/mobile`：落地 **A8**（Article 冲突副本保护或去 Web 引导；Outline 冲突明确引导去 Web 处理，绝不做假副本承诺）；收紧移动端 Inbox/Threads 噪音并再次执行 `verify:mobile-editor` + `sync:web-dist`；
  - `apps/clipper`：Popup 默认收敛为「标题 + Space + 1 键剪藏」（高级项折叠）；落地 **A9**（`!aiReady` 禁用 AI 按钮+提示）；严保 `verify-bundles.ts` 全部预算绿灯且零泄漏 `cl100k_base`/重图标包到 injected content script。
- **Wave 4 退出标准**：新用户冷启动 0 黑话 30 秒写下第一条；`⌘K` 搜文档不再被设置项抢占；Clipper 1 秒完成剪藏；全量门禁、bundle 审计与视觉基线全闭环。

---

## 4. 最终全量验收门槛（全部 Wave 完成后必过）

1. **静态、契约与预算门禁**：`bun run check:static`（含 `check:production-wiring`/`check:persisted-shape`/`check:code-health`）、`bun run check:i18n`、`bun run check:css-tokens`、`bun run check:icons`、`bun run check:motion`、`bun run check:knip`、`bun run check:deps`、`bun run check:mcp-ssot`、`bun run check:artifacts`、`bun run scripts/check-web-bundle-budget.ts`。
2. **编译与无缓存 Lint**：`bun run typecheck` + 全量无缓存 `bun run lint`。
3. **自动化测试**：`bun run test` + Playwright E2E（含 `layout-craft-gates`、`a11y-contrast-gates` 及 Diff / Project / Daily 双视图 / ContextPack / 提醒行为回归）。
4. **跨端协同验证**：`bun run verify:mobile-editor` + `bun run --cwd apps/mobile sync:web-dist` + `apps/clipper` bundle 预算校验 + 按 `docs/ui-baseline/INDEX.md` 规范刷新受影响页面的实机截图基线。

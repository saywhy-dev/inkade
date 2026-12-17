# Inkade Agent 与线程能力行业调研及信息架构大减法基线

> 记录时间：2026-12-17  
> 关联文档：[`docs/UI-UX-AND-AGENT-IA-MASTER-PLAN-2026-12-17.md`](./UI-UX-AND-AGENT-IA-MASTER-PLAN-2026-12-17.md)（统一合流总计划） · [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md) · [`docs/PRODUCT-STRATEGY-RESEARCH-AND-PRIMITIVES.md`](./PRODUCT-STRATEGY-RESEARCH-AND-PRIMITIVES.md) · [`docs/INTEGRATION-GUIDE.md`](./INTEGRATION-GUIDE.md)  
> 文档性质：**产品战略与信息架构（IA）决策基线**——汇总 2025–2026 社区与行业标杆调研、Inkade 现状源码级诊断，以及基于「Linear + Obsidian/Craft」范式的 Agent/线程大减法重规划方案。

---

## 一、核心结论（Executive Summary）

1. **市场到底接不接受笔记软件里的 Agent？**  
   **高度撕裂，但分界线极清晰**：知识工作者与开发者普遍**反感**“替人写笔记、满屏抢戏、高频弹窗审批的内置聊天/自主 Agent”（称其制造 **AI Slop** 与 **Review Fatigue**）；但真心**买单**两类能力——**技术隐身的低摩擦辅助**（语音骨架融合、严格闭卷研究综合）与**“干净知识底座 + 开放协议接入外部最强 Agent”**（本地/自托管数据主权 + 细粒度 MCP / CLI）。
2. **业界标杆如何处理 UI 里的“Agent 与线程”？**
   - **Obsidian（File Over App）**：本体几乎零 Agent/线程 UI，通过原生 CLI、Agent Skills 与 MCP 让外部 Claude Code / Cursor 读写知识库。
   - **Linear for Agents（AIG 规范标杆）**：自己不托管外部 Agent 运行时，因此**不设面向普通用户的独立“线程管理大盘”**；`AgentSession` 彻底寄生在 Issue 活动流与 Inbox 中，配置收口在 `Settings → AI & Agents`。
   - **Craft（物理拆分标杆）**：笔记本体 **Craft Docs** 保持极简，仅提供细粒度按文档/文件夹/日记授权的 MCP；真正管理多线程、切权限模式、审 Diff 的重型控制面被彻底拆分成独立开源桌面宿主 **Craft Agents**（底层运行 Claude Agent SDK / Pi SDK）。
   - **Notion 3.0 Custom Agents**：在团队自动化与权限隔离（Agent 权限独立、不继承人类权限 + Kill Switch）上很强，但因侧栏膨胀、性能下滑和 Credits 计费在个人笔记群体引发明显反感。
3. **Inkade 的核心定位校准**：  
   Inkade 的底层技术路线（6 口 SQL Scope Pushdown、5 级 TrustTier、MCP V2.5、双轨任务责任、`batchId` 跨实体可逆审计）完全踩在行业护城河上；**当前的问题出在前台 UI 越位——Inkade 并不托管外部 Agent 运行时，却造了完整的 `/threads` 控制台、裸露了 `AdeThreadBinding`/租约等协议词，并在非宿主环境下提供了半截落空的“占位派发”**。
4. **大减法方向**：**保留全部底层协议与安全治理护城河，前台彻底“去宿主控制台化”**——撤销一级侧栏的独立 `/threads` 工作台，将所有日常人机协作收口到 **收件箱（决策与批次回滚）+ 任务/文档/项目原位寄生**，将接入与排障收拢到 **设置 → 外部 Agent 与连接**。

---

## 二、行业调研：社区接受度与五大标杆范式（2025–2026）

> 调研来源覆盖：Reddit（`r/PKMS`、`r/ObsidianMD`、`r/Notion`、`r/ClaudeAI`、`r/AI_Agents`）、Hacker News 社区讨论，以及 Obsidian（Steph Ango / `kepano`）、Notion 3.0 官方博客与文档、Linear for Agents & Agent Interaction Guidelines 官方文档、Craft Docs / Craft Agents（Apache 2.0）、Granola、Google NotebookLM、Tana 的 2025–2026 公开产品形态与用户反馈。

### 2.1 社区真实情绪：排斥什么 vs 买单什么

| 维度 | 社区强烈反感（踩雷区） | 社区高度买单（甜点区） |
| :--- | :--- | :--- |
| **心智与存在感** | 侧边栏/命令菜单塞满 AI 按钮；强推“和你的第二大脑聊天”（用户普遍质疑泛泛问答不如直接用 ChatGPT/Claude） | **技术隐身**：默认是极速、安静的笔记与任务工具；AI 只在具体高频动作时按需浮现，不破坏心流 |
| **内容主权与质量** | Agent 自主往知识库大段写入总结与洗稿，制造无人阅读且夹杂隐蔽幻觉的 **AI Slop**；甚至引发“寻找零 AI 笔记软件”与屏蔽 AI 按钮脚本的反扑 | 严格区分**人类原文 / 不可变原始资料**与 **AI 派生建议**；输出带精确来源引文，所有写入可一键整批撤回 |
| **交互与心智负担** | 高频弹出审批卡或成堆候选摘要让人类逐条审校（**Review Fatigue**），把用户变成给 AI 擦屁股的低级编辑 | **静默自治 + 例外上浮**：授权范围内静默执行并留痕可回滚；只在真正阻塞或高风险外部动作时打断 |
| **隐私与生态边界** | 闭源云端黑盒读取全部私人笔记、捆绑昂贵且不透明的 Credits 计费、为了用 AI 被迫迁移到单一闭源生态 | 本地/自托管数据自主权 + 细粒度按空间/目录/文档授权的开放协议（MCP / CLI），允许用户自带外部最强 Agent |

### 2.2 业界五大标杆范式对比

| 标杆产品 | 核心范式 | UI 中如何呈现 Agent / 线程 | 核心亮点（值得 Inkade 吸收） | 局限或反面教训（Inkade 须规避） |
| :--- | :--- | :--- | :--- | :--- |
| **Obsidian + CLI / Skills / MCP** | 本地底座解耦派 | 本体几乎零 Agent/线程 UI；外部 Claude Code / Cursor 通过原生 CLI、Agent Skills、MCP 读写 Vault（衍生出 Karpathy “LLM Wiki” 范式） | 极致“File Over App”与零界面污染；把知识库当成跨会话长期上下文底座 | 纯文件缺乏服务端强制 Scope 隔离、防提示词注入边界与一等任务状态机 |
| **Linear for Agents (AIG)** | 协作对象寄生派 | **无独立线程控制台**；6 状态 `AgentSession` 直接寄生在 Issue 评论/活动流与 Inbox；管理收口在 `Settings → AI & Agents` | 人机协作黄金规范：一等参与者身份但**人类保留最终问责**；10s 内即时回响；过程计划透明；一键 `Open` 跳回外部宿主 | 专注工程 Issue 流，不覆盖个人长文沉淀与通用知识管理 |
| **Craft Docs + Craft Agents** | 双产品物理拆分派 | **Craft Docs** 仅留按文档/文件夹/日记细粒度授权的 MCP；多线程邮箱式工作台与权限切换（Explore / Ask to Edit / Auto）全部拆给独立开源桌面宿主 **Craft Agents** | 边界最清醒：**不托管运行时的笔记软件不背多线程控制台包袱**，真跑 Claude/Pi SDK 的宿主才做线程工作台 | 双产品配合对轻量个人用户存在切换成本 |
| **Notion 3.0 Custom Agents** | 重型内置雇员派 | 侧栏新增 `Agents` 专区 + 设置里的 Credits 计费监控与熔断开关；支持定时/数据库事件/Slack 触发 24/7 运行 | **独立非继承权限模型**（Agent 不继承人类用户权限，按页/列显式授权）+ Instructions 页面规则 + 一键 Kill Switch | 个人笔记用户强烈吐槽臃肿变慢、被强推 AI 与 Credits 计费焦虑 |
| **Granola / NotebookLM / Tana** | 无感场景工具派 | 几乎不向用户暴露“Agent/线程”词；分别包装为“笔记骨架 + 音频融合”“资料严格闭卷问答”“Supertag 自动化” | 零认知门槛，直击真实痛点；以人类输入或人类选定资料为强锚点，极低幻觉率 | 偏垂直单点场景，非通用开放知识与工作内核 |

---

## 三、Inkade 现状源码级自查（重构前基线证据）

截至 2026-12-17，对 Inkade Web 端、Mobile 端与 Server 端源码实查，定位出 **8 项结构性与实现级缺陷**（UX 启发式基准评分：**5.5 / 10**）：

| 编号 | 严重度 | 问题描述 | 源码证据 |
| :--- | :--- | :--- | :--- |
| **F1** | 高（Major） | **独立 Web/Mobile 端“派发 ADE”是空壳假闭环，且丢失「修订建议模式」**：Web 端只写一条 `PENDING_THREAD_PREFIX` 占位（`queued`）占位绑定并复制 Prompt，服务端 `upsertBinding` 不入队 `wake_event`，外部 ADE 不会启动；且 `payload.suggestionMode` 仅拼进展示摘要 `lastSummary`，传给 `buildTargetDispatchPrompt` 的 `extraInstructions` 彻底丢失该开关。移动端 `DocumentAiAdeSheet` 甚至硬编码旧列表 `["codex", "claude-code", "opencode", "paseo"]`，点击派发只插一条无人认领的 `queued` 记录且不复制剪贴板。 | `apps/web/src/features/shell/dispatch-ade/dispatch-ade-helpers.ts:128-181`<br>`apps/server/src/services/thread-binding-service.ts:255-294`<br>`apps/mobile/src/editor/DocumentAiAdeSheet.tsx:48,266-310` |
| **F2** | 高（Major） | **权限盾牌拿人类登录权限冒充外部 Agent 权限**：Web 与 Mobile 线程卡片顶部的“作用域盾牌（可写/审批门控/只读）”读取的是当前浏览者 `whoami.scope.permission`，而非该绑定对应外部 Agent Token 的真实 `TokenScope`。Owner 查看只读 Token 绑定的线程时，界面错误展示绿盾“可写”。 | `apps/web/src/features/threads/useThreadsWorkspace.ts:216,269`<br>`apps/web/src/features/threads/thread-projections.ts:151-167`<br>`apps/mobile/src/features/threads/ThreadDetailSheet.tsx:259,264` |
| **F3** | 高（Major） | **`/threads` 名实不符，且“查看 Diff”按钮不开 Diff**：侧栏叫 `AI 线程`，页头却承诺 `AI 活动与批次账本`（含修订批次），实际既无 `batchId` 列表也无撤回按钮；点击「查看修订 Diff」或「对比修订」仅普通 `openDocument(id)`，不自动打开修订 Diff 对比态。 | `packages/i18n/src/locales/zh-CN/agent.ts:9-11`<br>`apps/web/src/features/threads/ThreadsView.tsx:105-106`<br>`apps/web/src/features/threads/ThreadBindingCardParts.tsx:321-324`<br>`apps/web/src/features/threads/thread-projections.ts:80-145` |
| **F4** | 高（Major） | **任务委派不查宿主在线状态即强推“进行中”**：任务抽屉里的宿主下拉列表读取静态 `HOST_BRAND_REGISTRY`，不校验 `bridge_sessions` 在线状态；点击委派后后端立刻创建 30 分钟 `queued` 租约并将任务流转至 `started`，无桥接时会静默空转直至超时。 | `apps/web/src/features/tasks/components/TaskDualTrackSection.tsx:91-99`<br>`apps/server/src/services/task/delegation.ts:77-163` |
| **F5** | 中（Minor-Major） | **工程术语直接裸露 + 4 个重名结束操作混杂**：弹窗副标题直接出现 `AdeThreadBinding`、`Deep Link`；同一概念混用 6 种称呼；线程菜单同时出现 `取消线程`、`释放租约`、`归档会话`、`解除绑定`，其中后两个语义难分，`释放租约` 与不可逆的 `解除绑定` 还共用同一个 `UnlinkIcon`。 | `packages/i18n/src/locales/zh-CN/common.ts:488-504`<br>`apps/web/src/features/threads/thread-binding-actions.ts:71-103` |
| **F6** | 中（Minor） | **收件箱跳转 `/threads` 丢失选中项 ID**：`InboxDetailPane` 调用 `openThreads` 只传 `conflictMode`，未透传 `selectedItem.binding.id`，用户跳转后被迫在列表重新查找。 | `apps/web/src/features/inbox/InboxDetailPane.tsx:184-186` |
| **F7** | 中（Minor-Major） | **Web / Mobile / Inspector 三处能力割裂**：Web 仅 `running` 允许发 Steering，Mobile 允许 `queued/running/waiting_input`；Web 完整支持 `approval.options[]` 与 `adjusted` 调整意见，Mobile 只支持 `approved/denied`；Web 文档 Inspector 线程卡片既无就地审批/纠偏也无直跳详情入口；Web 站内还存在两套重复的纠偏输入栏组件（`ThreadBindingSteeringPanel` vs `ThreadSteeringBar`）。 | `apps/web/src/features/threads/ThreadBindingCard.tsx:116`<br>`apps/mobile/src/features/threads/ThreadDetailSheet.tsx:74-87`<br>`apps/mobile/src/features/threads/threads-helpers.ts:139-142`<br>`apps/web/src/features/docs/inspector/InspectorActivityThreadsTab.tsx:47-98` |
| **F8** | 低（Minor） | **入口冗余与配置碎裂**：`/connect` 已重定向到 `/settings/integrations` 但仍残留独立 `ConnectAiPage.tsx`；接入并治理一个外部 Agent 需在 `连接 AI 与采集`、`令牌与作用域`、`安全与审计` 三个二级设置页来回切换。 | `apps/web/src/router/settings-and-mobile-routes.tsx:29-34`<br>`apps/web/src/pages/ConnectAiPage.tsx`<br>`apps/web/src/pages/settings/registry.ts:154-206` |

---

## 四、「Linear + Obsidian/Craft」信息架构大减法蓝图

### 4.1 四条不可违背的重构红线

1. **去宿主控制台化（Learn from Linear & Craft）**：Inkade 不托管外部 Agent 进程，因此**不向普通用户提供独立的 `/threads` 主工作台或侧栏入口**；所有日常协作状态原位寄生在「任务」「文档」「收件箱」中。
2. **诚实动作，零空壳占位（Zero Fake Dispatch）**：绝不在独立浏览器或移动端往数据库硬塞无人认领的 `PENDING_THREAD_PREFIX` 占位 假线程。有宿主直连（`?embed=1` 且 `canSpawnThread`）或检测到本机在线 `BridgeSession` 时才触发实时派发；否则诚实提供**「复制结构化上下文给外部 AI」**（默认带精确引用与修订建议指令）。
3. **术语全清零（Plain Human Language）**：前台 UI 与 i18n 词典彻底清除 `AdeThreadBinding`、`ADE`、`租约 (Lease)`、`绑定 (Binding)`、`宿主 (Host)`、`Deep Link` 等实现术语；每个动作按状态互斥，绝不让两个结束动作并列猜谜。
4. **安全反馈必须真实（Honest Scope & Reversibility）**：权限展示严格绑定外部会话真实持有的 Token（独立非继承，对齐 Notion 3.0 与 Inkade 后端设计），拿不到则不显示假绿盾；把 `batchId` 一键整批撤回从设置深处前置到收件箱 `digest` 与文档动态栏。

### 4.2 决策矩阵：砍掉 vs 降级合并 vs 保留加码

#### A. 彻底砍掉（Cut List — 依零兼容原则一次性移除）

| 拟砍项 | 涉及代码 / 路由 / 文案 | 砍掉理由 |
| :--- | :--- | :--- |
| **独立主工作台 `/threads` 与侧栏 `AI 线程` 入口** | Web: `PRIMARY_NAV_ITEM_IDS` 移除 `"threads"`、`badgedPrimaryNav` 移除 `"threads"`、删除 `/threads` 路由与 `apps/web/src/features/threads/*`、快捷键 `G T`、`SpaceCollaborationTab` 跳线程按钮<br>Mobile: 删除 `apps/mobile/app/threads.tsx`、删除 `apps/mobile/src/features/threads/` 整页列表（共享轻组件迁移至 inbox/doc） | Inkade 不是 Agent 宿主；日常决策归收件箱，上下文追踪归文档/任务，排障归设置页折叠诊断区；消除“收件箱 vs 线程页”双头重复。 |
| **独立态“空壳占位派发”与移动端假派发 Tab** | `upsertDispatchBinding` 创建 `PENDING_THREAD_PREFIX` 占位 占位逻辑、`DispatchAdeDialog` 中的手填 `deepLink` / 标题表单；移动端 `DocumentAiAdeSheet.tsx` 中的 `ade` Tab 与硬编码 `ADE_HOST_KINDS` | 独立运行状态下点击派发不会启动任何外部 Agent，制造僵尸 `queued` 垃圾记录并透支用户信任。 |
| **4 个重叠的线程结束菜单项** | `thread-binding-actions.ts` 中并列的 `cancel` / `release` / `archive` / `unbind` | 前台收敛为按状态互斥的最多 2 个动作：活跃态仅保留 **`停止`**（后台自动优雅取消 + 释放），结束态仅保留 **`归档 / 移除记录`**。 |
| **伪造的“当前用户权限盾牌”** | `resolveThreadScopePosture`（Web & Mobile 读取 `whoami.scope.permission` 的全部调用） | Owner 登录时给只读 Agent 贴“可写”绿盾属于严重安全认知误导；必须等后端下发真实绑定 Token 权限摘要后再按真值展示。 |
| **冗余页面与重复组件** | 独立 `apps/web/src/pages/ConnectAiPage.tsx`；重复的 `ThreadBindingSteeringPanel`（统一合并至 `ThreadSteeringBar`） | `/connect` 已重定向设置页；消除两套样式/逻辑分叉的纠偏输入栏。 |

#### B. 降级合并与原位重组（Consolidate）

| 目标承载位 | 合并后的职责（唯一权威入口） | 关键交互补强 |
| :--- | :--- | :--- |
| **收件箱 `/inbox`**<br>*(Web & Mobile 唯一异步决策中心)* | **`待处理`（原 `exceptions`）**：阻塞提问/审批、并发冲突、执行失败、简报失败。<br>**`动态与简报`（原 `digest`）**：定时简报 + Agent 静默改写批次摘要。 | 1. 移动端 `TabsStatusBanners` 告警横幅改为直跳 `/inbox` 对应异常项（不再跳 `/threads`）；<br>2. 移动端审批补齐 `options[]` 选项按钮与「附带意见放行（`adjusted`）」；<br>3. 冲突卡片在收件箱内直接提供「停止其中一个」与直达文档 Diff 对比（`openDocument(id, { reviewDiff: true })`）；<br>4. `digest` 卡片前置 `查看 Diff` 与 `整批撤回 (batchId)`。 |
| **待办 `/tasks` & 抽屉**<br>*(Linear 式双轨执行)* | 保留「人类负责人」与「AI 协作者」物理双轨；保留 `ade` 筛选分组（更名为「AI 协助中」）。 | 1. 委派弹层优先读取 `bridge_sessions`，只对在线工具显示绿点可直连派发；无在线工具时诚实提供「复制任务上下文给外部 AI」；<br>2. 后端仅在外部 Agent 真正 `claim` 后才将任务状态自动推进到 `started`，未认领前保持原状态并标「等待认领」；<br>3. 抽屉内嵌该委派会话的紧凑动态条：进度步骤 + 追问输入（Steering）+ `停止` + `在原工具打开`。 |
| **文档 `/docs/$docId` & 今日 `/daily`**<br>*(写作/审阅原位协同)* | **划词 / `/dispatch` 入口**：按运行环境诚实分流（Embed 宿主直连启动 / 在线 Bridge 推送 / 独立态一键复制带锚点与修订建议指令的结构化上下文）。<br>**右侧 Inspector「批注与讨论」**：划词批注 + `@agent` 点名唤醒 + 批量批注汇总导出。<br>**右侧 Inspector「动态与信息」**：该文档关联的外部会话胶囊 + 版本历史 + `batchId` 一键回滚。 | 1. 修复 `suggestionMode` 丢失 Bug，使其真正写入生成的上下文 Prompt；<br>2. Inspector 会话胶囊升级为可操作态：展开可看步骤、发一句话追问、处理待审批请求、点击 `停止` 或 `在原工具打开`，不再是只读死卡片；<br>3. 命令面板 `@waiting` 选中后直接进入收件箱对应审批项或实体原位，不跳已移除的 `/threads`。 |
| **项目 `/projects/$projectId`** | 保留 Owner-Attested 指导文档（更名为「项目 AI 准则」），作为外部 Agent 进入项目时的防篡改程序记忆边界。 | 在项目概览清晰标注签署状态与覆盖范围，避免工程词“Attested Guidance”。 |
| **设置 → 外部 Agent 与连接**<br>*(合并 MCP + Token + 护栏 + Bridge 诊断)* | **一站式接入向导**（选工具 → 选三档安全护栏 → 圈定空间/标签/信任等级 → 复制 MCP 配置）+ **已连接 Agent 列表**（含仓库路径自动规则、在线 Bridge 状态、一键吊销 Kill Switch）+ 折叠的**「活跃会话诊断」**（给开发者排查异常用）+ **ContextPack 上下文包**。 | 1. 浏览器剪藏、RSS、Webhook、语音转写从此处拆出，归入独立设置项「采集与导入」，不再和外部 Agent 混杂；<br>2. `设置 → 语义检索与内置智能` 明确标注为“工作区内置能力”，与外部 Agent 彻底解耦；<br>3. `设置 → 审计与回滚` 专注跨实体审计查询与按 Agent / `batchId` 回滚。 |

#### C. 坚决保留且持续加码的底层护城河（Keep & Double Down）

- **服务端 6 口 Fail-Closed SQL Scope Pushdown** + **5 级 `ContentTrustTier`** + **Owner-Attested 触发器防篡改**：面向所有外部 Agent 的不可绕过安全笼子。
- **Streamable HTTP `/mcp` V2.5（40 工具 / 10 Toolsets / 5 Profiles / 7 Resources）** + **`@inkade/cli`** + **Embed `?embed=1` 双向桥**：保持完全宿主中立，完美承接 Claude Code / Codex / Cursor / BB / Pi / Craft Agents 等任意外部宿主。
- **底层协同数据模型**（`ade_thread_bindings`、`task_assignments`、`thread_wake_events`、`bridge_sessions`、`inkade.wake.v2` 防环点名路由、`detectBindingConflicts`）：全部作为后端协同协议保留，仅改变前台承载形态。
- **跨实体可逆审计（`audit_logs` + `batchId` 原子回滚）**：配合静默自治，是消除用户“怕 AI 写坏知识库”焦虑的终极底牌。

### 4.3 目标态主导航与信息架构对照

```text
【改造前 · 存在“宿主控制台”错位】
主导航：收件箱 | 今日 | 待办 | 项目 | 知识库 | [AI 线程 /threads (按需浮现)]
设置区：语义检索 | 连接 AI 与采集 (MCP+Clipper+RSS+Briefing+Bridge) | 令牌与作用域 | 安全与审计
移动端：底栏 4 Tab + 顶部横幅强跳独立 /threads 页

【改造后 · Linear + Obsidian/Craft 极简纯净版】
主导航（Web 5 项 / Mobile 4 Tab）：收件箱 | 今日 | 待办 | 项目 | 知识库   ← 100% 面向人类工作流
  ├── 收件箱 /inbox      ：待处理（审批/冲突/失败） · 动态与简报（静默改写 Diff + batchId 一键撤回） · 剪藏 · 稍后
  ├── 今日 & 文档        ：就地「交给外部 AI」（直连或复制上下文） · 批量划词批注 @agent · Inspector 活会话胶囊与回滚
  ├── 待办 & 项目        ：Linear 双轨委派（仅在线桥接直连，claim 后转进行中） · 项目 AI 准则
  └── 设置 Settings
        ├── 外部 Agent 与连接 ：一站式接入向导（Token + 三档护栏 + MCP） · 已连接 Agent 与一键熔断 · 活跃会话排障 · ContextPack
        ├── 采集与导入        ：Web Clipper · RSS · Webhook · 语音转写 · 定时简报
        ├── 语义检索与内置智能 ：本地 BM25+向量索引 · 多文档闭卷问答 · 文本润色（明确区分于外部 Agent）
        └── 审计与回滚        ：全链路放行/拦截日志 · 按 Agent/批次原子回滚
```

### 4.4 统一产品术语词典（所有 i18n 文案与 UI 强制对齐）

| 废弃词（禁止出现在用户可见界面） | 规范中文词 | 规范英文词 |
| :--- | :--- | :--- |
| `AdeThreadBinding` / `ADE 会话绑定` / `线程绑定` | **外部会话**（详情）/ **AI 协助**（状态） | External Session / AI Activity |
| `AI 线程` / `AI 活动与批次账本` | *(取消一级页面)*；排障处称 **活跃会话** | Active Sessions |
| `ADE` / `宿主 (Host)` | **外部工具**（直接显示品牌名如 Claude Code） | External Tool |
| `Deep Link` | **在原工具中打开** | Open in Tool |
| `派发 ADE` / `派发线程` | **交给外部 AI**（独立态）/ **委派给 Agent**（直连态） | Send to External AI / Delegate to Agent |
| `释放租约` / `解除绑定` / `取消线程` | **停止**（活跃态）/ **移除记录**（结束态） | Stop / Remove |
| `TokenScope` / `作用域` | **访问范围** / **权限边界** | Access Scope |

---

## 五、分阶段实施路线与验证门禁

1. **阶段 1（P0 · 止血修真，1–2 天）**：
   - 修复 `dispatch-ade-helpers.ts` 丢失 `suggestionMode`；
   - 移除 Web/Mobile 用 `whoami` 伪造的“作用域盾牌”，或在后端 `AdeThreadBinding` 补齐 `tokenId` / `tokenScopeSummary` 真实权限投影；
   - 修复任务委派过早推进 `started` 的问题（改为 `claim` 触发状态流转），委派弹层展示在线 `bridge_sessions`；
   - 给 `openDocument` 增加 `reviewDiff: true` 路由参数，让「查看修订 Diff」真正展开修订对比。
2. **阶段 2（P1 · 大减法收口，3–5 天）**：
   - 按零兼容策略物理移除 `/threads` 路由、`apps/web/src/features/threads/`、`apps/mobile/app/threads.tsx`、`PRIMARY_NAV_ITEM_IDS` 中的 `"threads"`、`badgedPrimaryNav` 默认项与冗余 `ConnectAiPage.tsx`；
   - 把审批（补齐 Mobile `options[]` + `adjusted`）、冲突处置（含「停止其中一个」）、`batchId` 撤回全部收口进 `/inbox`；
   - 把文档 Inspector 与任务抽屉里的会话卡片升级为可操作轻组件，合并重复的 Steering 组件；
   - 重写独立态「交给外部 AI」弹层（消灭 `PENDING_THREAD_PREFIX` 占位 幽灵占位与移动端旧 `ade` Tab），并全量清扫 `packages/i18n/src/locales/{zh-CN,en-US}/*` 工程术语。
3. **阶段 3（P2 · 设置重组与体验深化，3–4 天）**：
   - 重组设置页：`外部 Agent 与连接`（一站式接入向导 + 护栏 + 在线 Bridge + 折叠活跃会话排障 + ContextPack）与 `采集与导入` 分离；
   - 同步推进 [`PRODUCT-STRATEGY-RESEARCH-AND-PRIMITIVES.md`](./PRODUCT-STRATEGY-RESEARCH-AND-PRIMITIVES.md) 中的高价值通用原语（G1 批量划词批注导出/派发、G2 多文档闭卷综合、G3 语音骨架融合）。

> **同步受影响的工程门禁提醒**：执行阶段 2 物理删除 `/threads` 与 `ConnectAiPage` 时，需按 `AGENTS.md` 棘轮规则同步处理覆盖率/变异目标中已退役路径的 `retired: true` + `replacedBy` 迁移校验，同步更新 Web/Mobile E2E 用例与 `docs/ui-baseline/` 截图，并跑全套 `check:static`、`check:i18n`、`check:knip`、`lint`、`typecheck`、`test`。

---

## 六、后续产品决策试金石（防偏航守则）

未来任何与 AI / Agent 相关的新功能提案，进入排期前必须通过以下 **3 项检验**：

1. **宿主边界检验**：这件事是“跑 Agent 的宿主（Claude Code / Cursor / BB / Craft Agents）”该管的，还是“知识与工作内核（Inkade）”该管的？如果是前者，通过 MCP/Wake 暴露协议，绝不搬进 Inkade 前台 UI。
2. **零 AI 用户检验**：如果一个用户完全不接任何外部 Agent、只把 Inkade 当个人笔记与任务工具用，这个改动会不会在他的主界面留下哪怕一个多余的按钮、红点或晦涩术语？
3. **闭环诚实检验**：用户点下按钮后，系统是否真的发生了界面承诺的事？如果没有在线外部进程接单，就老老实实做“生成可复制的结构化上下文”，绝不制造假进度或假在线感。

# 工作区信任与连续性改造路线图（v3 · 含全仓组件与交互一致性收敛）

> 基线：`main@bd4772ac`（已合流 `main@09d7ebd7` V3.2–V3.4b，`eae8db81`）· 当前分支：`feat/workspace-trust-continuity`
> 第 1 批（**已实施完成并归档**，`afbd8cf3`）：[`openspec/changes/archive/2026-12-15-fix-workspace-trust-and-continuity/`](../openspec/changes/archive/2026-12-15-fix-workspace-trust-and-continuity/proposal.md)
> 第 2 轮（**包 A / 包 B / 包 C 全部已完成并归档（2026-12-15）**）：
> - 包 A（**已完成并归档**）：[`openspec/changes/archive/2026-12-15-wave2a-thread-demotion-and-mobile-native-ux/`](../openspec/changes/archive/2026-12-15-wave2a-thread-demotion-and-mobile-native-ux/proposal.md)
> - 包 B（**已完成并归档**）：[`openspec/changes/archive/2026-12-15-wave2b-visual-typography-and-scheduling-clarity/`](../openspec/changes/archive/2026-12-15-wave2b-visual-typography-and-scheduling-clarity/proposal.md)
> - 包 C（**已完成并归档**，`9f3bf8d8` + `89e2d719`）：[`openspec/changes/archive/2026-12-15-wave2c-knowledge-continuity-loop/`](../openspec/changes/archive/2026-12-15-wave2c-knowledge-continuity-loop/proposal.md)
>
> 第 3 轮 · 全仓组件与交互一致性收敛（**Wave 3A–3D 均已归档（2026-12-15）；均零 DDL / 零后端改动 / 严守 V3 隔离**）：
> - Wave 3A（止血与信任底线，**已归档**）：[`openspec/changes/archive/2026-12-15-unify-destructive-and-draft-safety/`](../openspec/changes/archive/2026-12-15-unify-destructive-and-draft-safety/proposal.md)
> - Wave 3B（Web 交互骨架统一，**已归档**）：[`openspec/changes/archive/2026-12-15-unify-workspace-navigation-menus-and-shortcuts/`](../openspec/changes/archive/2026-12-15-unify-workspace-navigation-menus-and-shortcuts/proposal.md)
> - Wave 3C（Web UI 原语收敛 + ESLint 护栏，**已归档**）：[`openspec/changes/archive/2026-12-15-consolidate-web-ui-primitives-and-arch-guards/`](../openspec/changes/archive/2026-12-15-consolidate-web-ui-primitives-and-arch-guards/proposal.md)
> - Wave 3D（原生 Mobile & Clipper 收敛 + 跨端对齐，**已归档**）：[`openspec/changes/archive/2026-12-15-unify-mobile-native-and-clipper-primitives/`](../openspec/changes/archive/2026-12-15-unify-mobile-native-and-clipper-primitives/proposal.md)

---

## 1. 三条顶层产品原则（本轮确立，长期有效）

1. **端分层战略（消除无谓跨端内耗）**
   - **桌面端主力 = Web / Desktop App**：承载深度写作、每日大纲、知识库整理、批量分拣与复杂日程排期。
   - **移动端主力 = 原生 Mobile App（`apps/mobile`）**：把体验和工艺投入集中在原生触控手感——悬浮胶囊底栏、原生 Bottom Sheet 单手操作、极速快记、通勤看待办与长文阅读。
   - **Web 站点的手机浏览器窄屏 = 次一等兜底**：仅保证不白屏、不溢出、核心入口可达（如第 1 批已补上的今日页“全部待办”入口），不再投入高成本微交互，引导高频手机用户使用原生 App。
2. **AI 协作范式降重（从“事前过程审批台”转向“事前护栏 + 事后原文 Diff”）**
   - 事前不靠在 Inkade 内频繁弹窗让缺上下文的用户机械点“同意”（Approval Fatigue），而是依靠既有 **Scoped Token + 6-mouth SQL Scope Pushdown** 自动护栏放行或拦截。
   - 事后在完整文档上下文内提供 **显式 Diff 审阅 + 一键回滚**（并取消 Web 打开文档后 `silentAckDelayMs` 自动吃掉待审旗标的行为，同时补齐移动端文档 Diff/回滚）。
   - **线程（Threads）降格**：从一等审批工作台退为行内 `AdeThreadChip` 胶囊 + 溯源跳回原宿主 ADE + 失败/阻塞才冒泡进收件箱 + 次级运行记录页（保留 `/threads` 路由不删，避免破坏 6 套 E2E 与导航契约）。
3. **微观视觉统一（补齐“排版阶梯 + 色点预算”，不破坏宏观骨架）**
   - 保持现役 `UX-DESIGN-SYSTEM.md` 宏观骨架（`44px` 顶栏、`40px` PaneHeader、`WidthScope`、10 skins 隔离），仅在 `packages/ui/src/theme/tokens.css`（L1 令牌真源，严禁写进 skin）补齐区分**阅读密度（16px/1.75）**与**调度密度（13.5–14px/1.45）**的微观排版阶梯，清理 Web 侧 `text-[10px]` 蚂蚁字，并实施每行色点预算。

---

## 2. 分期总览与主分支 V3.2 并发关系

### 第 1 批：信任与连续性基础修复 —— **已完成（`afbd8cf3`）**
- 载体：[`openspec/changes/archive/2026-12-15-fix-workspace-trust-and-continuity/`](../openspec/changes/archive/2026-12-15-fix-workspace-trust-and-continuity/proposal.md)（16/16 任务完成，14/14 静态门禁、`typecheck`、`lint`、937 项单测与 12 项相关 E2E 通过）。
- 已交付：收件箱原地归档与单事务 `POST /api/v1/documents/batch-triage`、复用 `triage.noteMarkdown` 的可选归档留句（X7）、今日与高亮按 `taskId` 直达 `TaskDetailDrawer` 及草稿/原位恢复、Web 手机今日页常驻“全部待办”入口、快记动词化与 4 模式统一回执/附件单点重试、线程空态 5 态分离、手机端去“按 C”提示、以及实查修复日程周标题双重 `-1`、空间子空间汇总计数与批注单位标注。

### 第 2 轮：3 个独立轻量包（包 A / 包 B / 包 C 全部已完成并归档，全不改 DB DDL）

| 批次 | OpenSpec 变更 | 当前状态 & 核心内容 | 与主分支 Foundation V3 关系 |
|---|---|---|---|
| **包 A** | `wave2a-thread-demotion-and-mobile-native-ux` | **已完成并归档**（`a174a08d` + Review 修复 `0414a6e4`）：原生底栏扶正 `tasks` + 失败/等待提醒承接 + 原生任务快捷 Bottom Sheet + 事后 Diff 闭环（去 Web `silentAckDelayMs` + 补原生修订 Diff/回滚）+ 线程 G1 技术字段折叠。 | 零后端改动 |
| **包 B** | `wave2b-visual-typography-and-scheduling-clarity` | **已完成并归档**（`d7a3e48b` + 列对齐/比例热修 `09880c70` + 字体栈/去 UI `font-mono`/`SelectTrigger` 高度/日程筛选统一 `8f2b33bc`）：L1 微观密度令牌、清空 Web/UI 蚂蚁字、清单定宽列与组级去重、排期越期轻提醒、命令面板 hybrid `AbortSignal` 竞态修复、`1440` 断点收敛与 ESLint 守卫，并补齐 v3/v6 像素级视觉核验。 | 零后端改动 |
| **包 C** | `wave2c-knowledge-continuity-loop` | **已完成并归档（9/9）**（`9f3bf8d8` + 合流 V3.4b 后收口 `89e2d719`）：**R1** 阅读批注单编辑面与草稿共享（含 Library 分栏提升与 `UX-DESIGN-SYSTEM.md:53` 修正）、**E** 本机继续上次（复用 V3.4a `user-scoped-storage` 与 `web-session-fence` 强制撤权清理 + 今日页轻量续写定位）、**F** 带出处纯 Markdown 摘录与去重插入、**K3** 降 `useDocumentInspectorQueries` CC（44→2）+ 默认一跳 + 6-mouth 授权语义边与连线点击查依据 + 全图方向/引文展示。 | 已合流 V3.2–V3.4b 并全量收口（零 DB DDL、零改 `patch-section.ts`） |

### 第 3 轮：全仓组件变体与交互逻辑一致性收敛（基于 4 路只读深查，零 DB DDL / 零后端改动）

| 批次 | OpenSpec 变更 | 核心收口范围（覆盖 4 路深查全部 P0/P1/P2 发现） | 建议执行顺序与并行关系 |
|---|---|---|---|
| **Wave 3A**（止血批，**已归档 2026-12-15**） | `unify-destructive-and-draft-safety` | 1) **破坏性操作三分法**（统一任务 4 入口/SavedView/ShareLink/项目归档与 13 处零确认高危入口至 `ConfirmActionDialog` / 5s Undo）；<br>2) **草稿防丢与批次提交**（修项目属性每键直写+弹 Toast、任务抽屉关闭等 flush、批注提交前清草稿、属性失败留脏值、创建弹窗 `useDraftCloseGuard` 与 IME 保护）；<br>3) **批量多选与跨端排期止血**（`Shift+Click` 全仓统一区间连选、`next_week` 排期下沉 `packages/core`、删 Mobile Clip 双排重复 Chip）。 | **第一优先**（风险最低、直接止血误操作与真 Bug） |
| **Wave 3B**（交互骨架，**已归档 2026-12-15**） | `unify-workspace-navigation-menus-and-shortcuts` | 1) **详情导航与视图控件统一**（废除 `LibraryStudioPreviewShell`、URL 返回恢复、7 处列表搜索统一、唯一 `ViewDisplayPopover` 与单一命名 SavedView 弹窗）；<br>2) **唯一通知与菜单元数据**（notifier 下沉共享层清零 14 处裸 `toastManager.add`、`EntityActionSpec` 驱动右键/更多菜单并清假快捷键）；<br>3) **单一快捷键与浮层守卫**（`useAppShortcut` + `overlayOwnerId` 自排除、清 7 份本地守卫、修 `c/e/Cmd+S/Cmd+F/Cmd+W/SidePeek/PdfStudyViewer` 与 3 个名实不符浮层命名）。 | 接在 **Wave 3A 之后** |
| **Wave 3C**（Web UI 原语 + 护栏，**已归档 2026-12-15**） | `consolidate-web-ui-primitives-and-arch-guards` | 1) **补齐小原语**：`StatusDot` / `FilterChip` / `SelectPopoverList` / `TaskCheckbox`；<br>2) **P0/P1 视觉家族收口**：清 ~28 伪徽章、7 角标、45 裸圆胶囊、14 套 Tab/桶切换、54+ 裸图标按钮与 4 档 `CloseIcon`、19 处虚线空态、~30 处语义提示条、12 处 Menu 手写单选、工具栏 Checkbox/Switch 混用与高频 129 处手写卡片；<br>3) **架构 ESLint 护栏**：新增 3 条 `inkade-arch/*` 规则锁死防回潮。 | 可与 **Wave 3D 并行**（纯 Web / `@inkade/ui` / ESLint） |
| **Wave 3D**（Mobile & Clipper，**已归档 2026-12-15**） | `unify-mobile-native-and-clipper-primitives` | 1) **原生原语与单 ToastHost**：`native/index.ts` 补齐 `MobileButton`/`MobileSearchInput`/`MobileBadge`/`MobileFilterBar`/`ConfirmActionSheet`，合并 5 处 `MobileUndoToast` 至唯一 `ToastHost`，收口 6 套搜索框与双套主题 token 词汇；<br>2) **原生交互与跨端对齐**：`packages/core` 定义 `ActionSafetyPolicy` / `SwipeActionSpec` / `TaskActionContract`，修 Agenda 长按与优先级 Undo，统一 5 核心页搜索筛选，补齐原生 `TaskDetailSheet` 编辑/删除（严守 `<= 220L` 路由壳与不碰 `mobile-editor/**`）；<br>3) **Clipper 共享编排**：三端共用 `buildClipPayload`/`submitClipWithFeedback`，Extension 迁 `@inkade/ui`，Shadow DOM 薄原语守住体积红线。 | 可与 **Wave 3C 并行**（纯 Mobile / Clipper / `packages/core`） |

### 第 4 轮：基于已封板 Foundation V3（含 V3.5 `@inkade/editor-host`）已全部落盘为 OpenSpec（已接入 Spec Harness 面板待命）

| 编号 | 能力 | OpenSpec 变更（Spec Harness 可直接启动） | 说明 |
|---|---|---|---|
| **M3 · 8.3** | 原生移动端阅读器/编辑器手感精修（下滑压缩属性、选字就近弹批注/引用/待办、宽表与代码块内滚、软键盘避让） | [`wave4-mobile-editor-reading-ergonomics`](../openspec/changes/wave4-mobile-editor-reading-ergonomics/proposal.md) | V3.5 已完成 `packages/editor-host` 独立拆包，已解锁；直接基于独立宿主包与 `bridge-contract.ts` 实施。 |
| **A3** | 离线批量版本乐观锁与断点恢复 | [`wave4-offline-batch-optimistic-locking`](../openspec/changes/wave4-offline-batch-optimistic-locking/proposal.md) | 基于 Sync V3 `object.patch` + 统一 Web/Mobile SQLite Outbox，补齐逐项 `expectedVersion` 与部分冲突隔离。 |
| **X1 / X4 / X6** | 决定书签 / 手机采集来源接力 / 保存视图复盘 | [`wave4-open-object-knowledge-workflows`](../openspec/changes/wave4-open-object-knowledge-workflows/proposal.md) | 零 DDL 借力 V3.2 Open Objects 与 V3.3 `ObjectQueryAST`，全走 6-mouth SQL Scope Pushdown。 |
| **G2（重新定位）** | 文档修订级分段 Diff 接受/拒绝 | [`wave4-revision-hunk-review`](../openspec/changes/wave4-revision-hunk-review/proposal.md) | 坚守“事前护栏 + 事后原文 Diff”范式，为 `article`/`clip` 修订补齐 hunk 级选择性保留/回滚与 `CommandPipeline` 留修订落盘。 |

---

## 3. 明确不做 / 合并 / 移出 —— 最终决策账本

1. **决策变更记录（正式推翻旧版“暂不换手机底栏 5.5”）**：
   - 旧版曾暂缓替换手机底栏。经重新审视产品定位，确认**线程审批不应占据移动端一级导航心智**，且原生 App 承担移动主力角色，因此正式在 **包 A** 推进原生底栏升级为 `今日 / 待办 / 收件箱 / 知识库`（同时以 Inbox/Banner 承接失败与等待提醒，确保零漏报）。Web 手机窄屏维持现状兜底。
2. **今日顶部默认 5 条待办折成“只显 1 件”（原 5.3–5.4）→ 不做**：
   - 源码实证 `DailyTodayFocusStrip` 在 0 任务日已直接 `return null`，有任务时默认仅展 5 条紧凑单行（<150px），`OnboardingGuideCard` 也不在正文内挡打字；强行折成 1 条反而拖慢早起扫全局。
3. **看板“菜单指定插到某列第 N 张卡之前”的精确插槽排序（原 6.3 T4）→ 不做**：
   - 移动端采用包 A 的原生 Bottom Sheet 快速改状态/改排期（默认落列首/尾），不做繁琐的二级卡片插槽选择器；亦不为任务新增 `pinned` 数据库字段。
4. **X2 独立“会前页” → 不单建，未来并入现役 Briefing**：
   - 仓库已有 40+ 文件的 Briefing 简报体系，未来真需会前议程时作为 Briefing 新预设接入，不造双入口。
5. **X3 今日预算试移模拟器 & X5 引用来源更新回查 → 砍掉冷冻**：
   - X3 中唯一高频价值（排期日 ≠ 截止日）已纳入包 B（T2）；X5 属于前置 F 尚未验证频率前的过度超前设计。
6. **M6（15.2）招募 5 位真实外部用户盲测作为 OpenSpec 放行卡点 → 移出代码计划**：
   - 未发布零外部用户阶段不绑定到代码 OpenSpec 任务清单，保留为发版前独立用户内测脚本。

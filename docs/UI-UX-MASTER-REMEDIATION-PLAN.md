# Inkade 全平台 UI/UX 系统治理与产品体验主计划（v3.0 可执行终版）

> **权威口径**：本文档为 Inkade 全平台（Web `apps/web`、移动端 `apps/mobile`、桌面壳 `apps/desktop`、剪藏扩展 `apps/clipper`、共享层 `packages/core` / `packages/db` / `packages/ui` / `packages/editor` / `packages/editor-host` / `packages/cli` / `packages/i18n`）UI/UX 深度治理的**唯一权威可执行主计划**。
> **基线与评审状态**：已基于 `HEAD = 4a4ada6b`（含 `f21a5e00` 7 条 DAG 锁、`186da5d0` Sidecar 优雅关停与移动/剪藏加固、`4a4ada6b`）完成**双模型对抗式 Plan Review**，8 项 Blocker、2 项假阳性/降级、7 组波次撞车与全部行号漂移均已闭环修订。
> **工程纪律**：单线复用工作树（WIP=1）；每个生产切片严格控制在 **`<=35` 生产文件**（留足 `check:diff-budget` 40 warn / 60 fail 余量）；`apps/mobile/app/** <=220L`；`zh-CN`/`en-US` 100% 对称 i18n；`feature`/`refactor` 严禁触碰 Tier G1/G2（Tier G1 改动强制走独立 `governance` 前置/收尾切片）；凡改 UI 切片均同步 `prepare:mobile-editor`（触及移动编辑器时）与受影响 `docs/ui-baseline/`。

---

## 一、已锁定的 7 项核心设计与产品决策（含 Plan Review 护栏修正）

| 编号 | 决策主题 | 锁定方案与工程护栏 |
| :--- | :--- | :--- |
| **D1** | **皮肤精简（10 → 3 套）+ `pixel` 清理 + `linear` 定位** | 仅保留 **`inkade` / `minimal` / `linear`** 3 套极简皮肤，彻底移除其余 7 套及 `SketchStrokeRuntime`、`windows-98` `fixed-light` 补丁，**并随同清理 `pixel` 图标包与 `pixelarticons` 依赖**。**护栏**：① 必须先发独立 Tier G1 治理前置切片 **`W6-00`** 清理 `css-pill-token-audit.ts` 与 `check-licenses.ts`，再执行删肤；② **`W1-03`（删肤）先于 `W1-01`（调色）**；③ `linear` **标准 Light/Dark 保留招牌冷灰美学**（补齐冷灰 `--sidebar`/`--studio-ground`/`--sidebar-border` 消冷暖双拼），**仅在 `light-dimmed`/`dark-dimmed`/`sepia` 下切入 `--inkade-surface-*`**（与 `inkade` 皮肤策略同构），同时把 `linear/skin.css` 硬编码字面量改消费语义变量；④ 修复 `preferences-merge.ts:181` `rehydrate()` 非法皮肤值显式回落 `DEFAULT_INKADE_SKIN_ID ("inkade")`。 |
| **D2** | **Agent `@agent` 与 Steering 诚实化收口** | 无真实在线消费者时隐藏 Steering 发送框与 `@agent` 触发器，并将 `TaskDelegateDialog` 确认按钮禁用/降级为「复制交接上下文」；合并双通道、清零 `@ @agent`（5 处）、移除无上下文「收件箱」兜底按钮、清理用户可见废弃术语与演示 seed 假运行态。**护栏**：① **严禁一刀切短 TTL 误杀事件型 Hook**——按信道分级保活：`watch: true` 用 `2–3min` 严格 TTL + `watch.ts:327-350` 退出发 `offline`；MCP 会话在 `apps/server/src/mcp/server.ts:361-378` 每次请求顺手刷 `lastSeenAt`；Hook-only（`hookDialect != null && !watch`）补 `SessionEnd` 离线 + 同机 PID 探测 + `30–60min` 宽松「待命（Hook 已挂载）」态；② **历史 `"interrupt"` 读侧保活兼容**——严禁直接删 `AGENT_STEERING_MODES` 枚举导致 `automation.ts:78-79` Zod 解码失败将旧队列清零为 `[]`，须在读侧反序列化将历史 `"interrupt"` 折算为 `"queued"`，仅下线 UI 切换与新写入；③ **`get_thread_binding` 保持纯只读**——禁止直接升 `requiredPermission` 破坏只读 Token 轮询（`tool-filter.ts:23-29`），将消费动作拆入 `manage_thread_binding` 或独立工具 `consume_thread_steering`（当前 40/42 上限内）。 |
| **D3** | **资料库列表会话 Tag 权重** | 常规会话不在列表行占用标题空间；**仅在「等待决策（`waiting_input`）/ 失败（`failed`）」异常态时显示极简状态点**；同步澄清 `showAdeBadge` 设置开关文案为「异常会话提醒点」。 |
| **D4** | **任务创建分层双轨（Review 修正锁定）** | **① 高频行内/浮层轻连录（4 处 + 日程网格）**：`DocumentTasksPopover`、`DailyFocusTasksList`、`ProjectTasksSection`、`AgendaBacklogSection` 及日程网格保留无边框紧凑 `TaskComposer`，**将 `TaskComposer.tsx:257` 的裸 `<Textarea>` 升级为轻量无边框 `RichMarkdownComposer`（按需展开）+ 尾部加「↗ 展开完整捕获」按钮**，彻底避免 Popover 叠 Dialog 焦点冲突与连续回车录入断流；**② 完整模态 `QuickCapture` 单源**：全局 Cmd+K、`/tasks` 分组 `+`（`TasksVirtualList.tsx:66-92` 已接入）、桌面 `/quick-capture` 悬浮窗及行内主动展开统一进入 `QuickCapture`（为 `quick-capture-types.ts:94-105` 补全 `linkedDocumentId` / `dailyTaskMode` / `unscheduled` prefill 字段）。 |
| **D5** | **日程空白网格新建触发方式** | 改为**拖拽拉框（`>=10px`）或双击空白网格**弹出新建微卡片；**单击空白仅关闭当前弹层或取消选中**（消费指针事件防连锁误触）；补齐键盘新建与触屏交互验证。 |
| **D6** | **三里程碑交付节奏（M1 → M2 → M3 + Phase B）** | 将原 58 项 Phase A 拆解为 **3 个可独立演示交割的里程碑**：**M1（止血、删肤与视觉/原语地基）** → **M2（20 张实机截图 + D2/D3/D4/D5/D7 核心心流清零）** → **M3（全仓扩散 P1、表单排雷与全端本地化）**；之后独立评估 **Phase B（W5 增强池 + W6 独立门禁 PR）**。 |
| **D7** | **统一筛选器重构（方案 A + 几何护栏）** | `UnifiedFilterBuilder` 重构为**紧凑双栏主从**（`w-[min(420px,calc(100vw-24px))]` = 左栏 `132px` 固定 5–6 维度 + 右栏 `288px` 直出选项，彻底消灭「← 返回按钮」）+ 顶部**跨维度全局直搜**（`Space` 连选不清空、`Enter` 选中并清空待输下一条件、`Escape` 清空/关闭）+ `UnifiedFilterChipsBar` 值区可点原地改值 & 未知维度渲染可删错误胶囊 + 窄屏（`<640px`）退化底部 Sheet 且禁移动端 `autoFocus`。**护栏**：① 增加 `align` prop，**`InboxView.tsx:234` 强制传 `align="start"`**（防止在 272px 左栏最左端向左冲出屏幕），Library/Tasks 传 `align="end"`；② 左栏单选/布尔维度仅在 `allowExclude === false` 时直接 Toggle，否则提供三态（含排除）或右栏操作符切换，绝不丢失 `is_not`。 |

---

## 二、审计纠偏与排除留痕（防止重复踩坑）

| 历史条目 | 复核实证结论 | 处理 |
| :--- | :--- | :--- |
| 原初稿 `P1-08`（紫色提交按钮） | 位于 `scripts/fixtures/showcase/zh-CN/sandbox-simulator.html:141`，属隔离沙盒演示 HTML 非主应用 UI | 永久剔除 |
| v2.0 `W1-01`（深色危险按钮 2.89:1） | **假阳性**：Chromium 实测 `inkade-skin.css:73-89` `(0,3,0)` 胜过 `control-ui.css:119-121` `(0,2,0)`，实际 `--destructive-foreground = oklch(0.17 0 0)` 对比度 **6.61:1**；且删除 `control-ui.css:121` 会直接撞坏 Tier G1 `scripts/check-css-tokens.ts:17-24,558-561` | 剔除假阳性，**保留 `control-ui.css` 必需声明**；仅修实锤的 `linear` 2.60:1 占位符与表面断裂，并实测核验 `minimal` 深色与 `--warning`/`--success` 前景 |
| v2.0 `W0-09`（AI 权限 `?? "admin"` 越权） | **非安全越权**：服务端 `ai-rewrite-service.ts:182,208,253` 与 `semantic/workspace-ops.ts:88` 已全量 `assertAdminPrincipal` 强制拦截 | 降级为 **P1 UI fail-open 诚实性修正**（归入 M3 `W3-10`，区分 `isPending` 与 `isError → Read`） |
| v2.0 W1 门控（等待 Editor/UI DAG） | `f21a5e00` 已落地 `dev` 并锁定 7 条 DAG error 规则（含 `ui-dag-lib-boundary` 与 `editor-dag-reader-boundary`） | **W1 前置门控已解锁**；全切片执行须严格遵守新 DAG 边界并跑 `check:deps` |

---

## 三、20 张截图 + 筛选器 + 4 项实锤专项完整溯源表

| 来源 | 用户反馈 / 核验现象 | 归属里程碑 | 映射工作项 |
| :--- | :--- | :--- | :--- |
| Batch 1 · 图 1 | 演讲者备注黄色双边框 + 下方 ~144px 空白 | M2 | `W2-11` |
| Batch 1 · 图 2 | 文档标题左侧 Emoji 图标过小（~40%–47%） | M2 | `W2-09` |
| Batch 1 · 图 3 | 4 个文档状态图标全雷同 | M2 | `W2-10` |
| Batch 1 · 图 4 | `@ @agent` 双符号 + 批注「0 条讨论」与「全部 (2)」困惑 | M2 | `W3-02`、`W3-03` |
| Batch 1 · 图 5 | 给运行中 Agent 发消息是否真有用 + 「收件箱」溢出卡片 | M2 | `W3-04` |
| Batch 1 · 图 6 | 待办行右侧 hover 操作区静默占 ~120px | M2 | `W2-05` |
| Batch 1 · 图 7 | 暖纸/浅色下剪藏、待整理等发灰发土 | M1 | `W1-01` |
| Batch 1 · 图 8 | 暖纸发灰 + 「筛选 1」与「移动采集」高度差 4px | M1 / M2 | `W1-01`、`W2-01a`、`W2-02` |
| Batch 1 · 图 9 | 资料库列表行右侧 hover 占位 + 「2 个会话」挤成 1 字 | M2 | `W2-05`（已合并 `W2-06`） |
| Batch 1 · 图 10 | 高亮卡片底栏上 8px / 下 14px 不对称 | M1 / M2 | `W2-03` |
| Batch 1 · 图 11 | 侧边栏空间菜单点击「字段 Schema」没反应 | M3 | `W3-09` |
| Batch 1 · 图 12 | 批注高亮重下划线 + 左右贴字 + 淡化灰正文 | M2 | `W2-12` |
| Batch 1 · 图 13 | 项目状态 Tag 蓝紫字撞暖橙框 | M1 | `W1-07` |
| Batch 1 · 图 14 | 配色圆点多余外圈挤撞 + 同屏重复「所属空间」 | M1 / M3 | `W2-04`、`W3-10` |
| Batch 1 · 图 15 | QuickCapture 标签补全浮层四角露直角 | M1 | `W1-02` |
| Batch 1 · 图 16 | 双链悬浮预览卡 Tag 胶囊过肥（24px） | M1 / M2 | `W2-08` |
| Batch 2 · 图 17 | 同屏三重离线提示（横幅 + 右上胶囊 + 标题栏） | M2 | `W3-01` |
| Batch 2 · 图 18 | 日程新建重复时间 + 单击误触 + 简陋纯文本添加任务 | M2 | `W3-05`、`W3-08` |
| Batch 2 · 图 19 | 日程「待办快捷编辑」全天高亮 45m、双图标、按钮打架 | M2 | `W3-06` |
| Batch 2 · 图 20 | 全天/跨天任务无法手动横向拉长或缩小 | M2 | `W3-07` |
| 追问 · 筛选器 | 二级钻取反复点返回 + 胶囊值区不可点改（D7） | M2 | `W2-02` |
| 专项 · 演示模式 | `96vw×92dvh` + 20% 透明 0px 模糊遮罩露边 + 丢 `paperSepia` | M2 | `W2-13` |
| 专项 · Mermaid | 硬编码冷灰 Hex + `#ffffff !important` + 二元缓存键 | M2 | `W1-09` |
| 专项 · PowerTable | 每行重复「打开」锁死 136px 列；原始 ISO tooltip | M3 / W5 | `W2-14`、`W3-12`、`W5-05` |
| 专项 · 知识图谱 | Token 角色碰撞（暗化边/点/正常边同色）+ 重排坍缩 | M2 / M3 / W5 | `W1-09`、`W2-14`、`W5-05` |
| 专项 · 外部 Agent | `AutonomyDial` 滑块浅色差仅 0.025 + 每行常驻红盾牌过重 | M3 | `W2-15` |

---

## 四、三里程碑执行蓝图（Phase A：M1 → M2 → M3）

```mermaid
flowchart LR
  subgraph M1["M1 · 止血、3 套皮肤瘦身与视觉/原语地基（可独立验收）"]
    W0["W0a/b/c: 11 项原生与数据安全 P0 止血"]
    G0["W6-00 (governance): 清理 Tier G1 皮肤白名单"]
    S1["W1-03a/b/c: 删 7 套皮肤 + pixel 图标包 + rehydrate 修复"]
    T1["W1a/b/c: 3 套皮肤表面与 linear/Sepia + Portal + Badge + 静态原语色"]
    P1["W2a: packages/ui 原语尺寸/Indicator/ConfirmAction/ColorSwatch/微胶囊地基"]
    G0 --> S1 --> T1 --> P1
  end
  subgraph M2["M2 · 20 张截图 + D2/D3/D4/D5/D7 核心心流清零（可整套演示交付）"]
    M2_UI["M2a–c: D7 双栏筛选 / 零占位 Hover+D3 / Hero+枚举 / 编辑器+演示+Mermaid+PDF"]
    M2_FLOW["M2d–g: 四端离线唯一仲裁 / D2 分级诚实化+兼容 / 双端日程+跨天 / D4 分层 QuickCapture"]
    M2_UI --> M2_FLOW
  end
  subgraph M3["M3 · 全仓扩散 P1、表单排雷与跨端长尾收口"]
    M3_A["M3a–c: 全站 25+ 工具栏齐平 / PowerTable+废纸篓+图谱+AutonomyDial / Schema+导航+表单10裂痕"]
    M3_B["M3d–f: 反馈可逆与吞错清零 / 键盘菜单 / OS 快捷键(零⌘)+剪藏+桌面退出flush+全端枚举本地化"]
    M3_A --> M3_B
  end
  subgraph PhaseB["Phase B · 独立增强与门禁 PR"]
    W5["W5: 桌面原生 / 设置 IA / 空态 / A11y / 图谱低数据"]
    W6["W6 (governance): ESLint/i18n 守卫 + 基线总检 + 性能独占压测"]
    W5 --> W6
  end

  W0 --> M2_UI
  P1 --> M2_UI
  M2_FLOW --> M3_A
  M3_B --> W5
```

---

### Milestone 1（M1）— P0 止血、3 套皮肤瘦身与视觉/原语地基

> **M1 验收交付物**：数据安全与四端阻断 P0 清零；仅剩 3 套皮肤（`inkade`/`minimal`/`linear`）且无冷暖双拼与浮层直角；共享 UI 原语高度、色板、确认框、微胶囊全部就位，供 M2/M3 零返工消费。

#### M1-A：W0 跨端原生与数据安全 P0 止血（11 项，拆为 3 小片或按需 1 片 `~25–28` 文件）

| ID | 现象 | `HEAD (4a4ada6b)` 精确证据 | 修复方案 | 验收标准 |
| :--- | :--- | :--- | :--- | :--- |
| **W0-01** | 桌面关闭 `main` 窗直接销毁窗口导致托盘「Show Inkade」失效（注：`186da5d0` 已于 `lifecycle.rs:316-377` 加固 Sidecar 优雅关停；真退出 WebView flush 统一归口 `W4-08` 防双写） | `apps/desktop/src-tauri/src/lib.rs:285-294,396-399`；`apps/desktop/src-tauri/src/sidecar/lifecycle.rs:316-377` | 在 `lib.rs` 为 `main` 窗口拦截 `WindowEvent::CloseRequested`，默认 `prevent_close()` + `hide()` 至托盘，仅托盘 Quit / 显式退出触发关停 | 关主窗后托盘稳定恢复窗口；`cargo test` 通过 |
| **W0-02** | 剪藏 Reader 图片灯箱关闭按钮浅色不可见 | `apps/clipper/src/content/styles/reader.ts:764-795`；`ReaderOverlayContent.tsx:260-263` | 固定亮色前景与焦点环、补 `aria-label` | 深浅主题对比度 `>= 4.5:1` |
| **W0-03** | 剪藏 Reader 全屏单键快捷键穿透宿主页 | `apps/clipper/src/content/ReaderOverlayHotkeys.ts:106-155` | 捕获阶段监听并 `stopPropagation()` | 宿主页热键间谍 E2E 零穿透 |
| **W0-04** | 剪藏 Reader 无焦点陷阱、Zen 顶栏仅 hover 显形 | `ReaderOverlayHotkeys.ts:53-70`；`reader.ts:96-112` | 打开聚焦容器、限制 Tab 环、补 `aria-modal`；`:focus-within` 显顶栏 | 键盘 Tab 不逃逸；Zen 键盘可用 |
| **W0-05** | 剪藏 Popup 收据卡被 Toast 桥接秒清且整窗下跳 96px | `apps/clipper/src/ui/popup.tsx:76-95`；`apps/clipper/src/ui/shared/useClipperToastBridge.ts:10-51` | 收据状态与瞬态 Toast 解耦；移去 `mt-[96px]` 改内联收据卡 | 收据持久可见，弹窗零跳变 |
| **W0-06** | 移动端「速记 → 今日」选项/标签不可达（**注意 `capture.tsx` 已 213/220L，仅余 7 行红线**） | `apps/mobile/app/capture.tsx:193`（213L）；`CaptureComposerBody.tsx:53`（死 prop）,`406,544-552`；`CaptureAccessoryToolbar.tsx:269-271,350` | **先抽子组件/hook 保证 `capture.tsx <=220L`**；接通死 prop `onToggleOptions` 或在 Note+Daily 保留独立标签/选项按钮 | 「速记→今日」可达标签面板；`check:health:strict` 全绿 |
| **W0-07** | 移动端「丢弃并重置副本」确认框误用矛盾文案「不会被自动删除」 | `apps/mobile/src/features/settings/SyncHealthContent.tsx:634-650`；`i18n/{zh-CN,en-US}/sync.ts:152,160` | 更换准确破坏性提示文案（明确将丢弃未同步本地队列，引导先导出逃生包） | 高危确认框双语文案准确无矛盾 |
| **W0-08** | 移动端切换工作区遇 `storage_unavailable` 仍弹破坏性确认框显示 0 项 | `apps/mobile/src/features/settings/WorkspaceSwitcherContent.tsx:107-129` | 区分「确认有未同步项」与「本地存储异常」两态，异常态不显示矛盾 `0 项` | 存储异常提示与数字自洽 |
| **W0-09** | 接受邀请切工作区漏调 `queryClient.clear()` 导致跨工作区数据串台 | `apps/web/src/pages/InviteAcceptPage.tsx:251-256`；`packages/sdk/src/react/mutations/workspaces-account.ts:163-179`（对照 `WorkspaceSwitcher.tsx:212`） | 切换 `activeWorkspaceId` 时对齐 `WorkspaceSwitcher.tsx:212` 执行 `queryClient.clear()` 并校验导航重取顺序 | 跨工作区切换零旧工作区缓存残留 |
| **W0-10** | ① 一次性明文 `rawToken` 无保存确认且切项静默丢弃；② 模板 Schema 暗绑 `spaces[0]?.id` 且服务端不校验 `spaceId`（**锁定无空间锚点策略**） | `apps/web/src/pages/connect-ai/TokenPresetSection.tsx:354-397`；`apps/web/src/pages/settings/templates/TemplateFormDialog.tsx:148-156,203,293-295`；`apps/server/src/services/entity-property-schema-service.ts:254` | ① 签发结果走 `TokenRevealDialog` 保存确认门控，未确认切换 Host/Preset 弹警告；② 模板 Schema 改用 `spaceId: null`（DB/API 原生可空，零 Drizzle/Sync 迁移），同步放开 `TemplateFormDialog.tsx:293` 渲染条件；③ **服务端 `upsertSchema` 强制校验任何显式 `spaceId` 属于当前工作区、未归档且可写** | 密钥不静默丢失；模板 Schema 不污染无关空间；非法 `spaceId` 被服务端拒绝 |
| **W0-11** | QuickCapture 内嵌语音转写绕过 `useDraftCloseGuard` 直接关窗丢弃草稿 | `apps/web/src/components/QuickCaptureFormFields.tsx:465-471`；`apps/web/src/components/QuickCaptureDrawer.tsx:96-104` | **仅改 `onTranscribed` 单点回调**（不在 W0 重构表单）：非 Daily 已有草稿时默认追加正文或走草稿守卫，补回归单测锁定至 `W3-08` | Task/Space 编写态录音不丢草稿 |

#### M1-B：Tier G1 治理前置 + 删 7 套皮肤与 `pixel` 图标包（严格先于 `W1-01`！）

| 切片 | 内容 | `HEAD` 精确证据与完整清单 | 门禁要求 |
| :--- | :--- | :--- | :--- |
| **`W6-00`（独立 `governance` PR）** | 清理 Tier G1 皮肤硬编码白名单，为删肤铺路 | `scripts/lib/css-pill-token-audit.ts:23-31`（`REQUIRED_CUSTOM_PILL_RADIUS_SKINS` 缩减为 `["linear"]`）；`scripts/check-licenses.ts:67-82,561-571`（移除 `sketch/excalifont.css` 与 `retro-system-font.css` 强存在校验） | `INKADE_TASK_KIND=governance`；`check:licenses` + `check:css-tokens` + `check:protected-paths` 全绿 |
| **`W1-03a`（核心删肤 `~32` 文件）** | 移除 7 套皮肤注册、loader、vendor 目录与 7 个 wrapper | `packages/core/src/{preferences-pure.ts:71-82,theme/appearance-tokens.ts:274-440}`；`packages/ui/src/control-ui/{skin-ids.ts,skin-loader.ts:29-51,all-skins.css,skins/{7}.ts}`；`packages/ui/src/vendor/skins/{7目录 + retro-system-font.css}`；`packages/editor-host/src/mobile-editor-vite-shims.ts:58-60,188-190`；`apps/clipper/src/shared/storage/settings.ts:244`、`apps/clipper/scripts/build.ts:133-149,219-222` | 同步更新 `skin.test.tsx`、`appearance-tokens.test.ts:159`、`AgendaEventPopover.test.tsx:371-434`、5 个 `e2e/*.spec.ts`、`mobile-editor-vite-shims.test.ts`；跑 `check:knip` + `prepare:mobile-editor` |
| **`W1-03b`（残余 CSS/回退/文档 `~14` 文件）** | 清理 `windows-98`/`modern-apple`/`cuicui`/`rig` 残余补丁、修复 `rehydrate()` 回退与文档词条 | `packages/ui/src/control-ui/{skin.tsx:91,325,control-ui.css:62,139-158,292-304,control-ui-base.css:247-327}`；`packages/ui/src/theme/{tokens.css:9,shiki.css:11-13}`；`packages/ui/src/appearance/SkinSelectControl.tsx`；`packages/ui/src/composites/SettingRow.tsx:265`；`inkade-dialog.tsx:5,142`；`apps/web/src/features/shell/preferences/preferences-merge.ts:181`（**`rehydrate()` 非法皮肤统一回落 `DEFAULT_INKADE_SKIN_ID`**）；`apps/web/src/pages/settings/descriptors.ts:174`；`packages/i18n/src/locales/*/settings.ts:101-124`；`README.md:186`、`THIRD-PARTY-NOTICES.md:66` | 补全 7 旧皮肤 × 四端存储回落单测；`check:i18n` + `check:css-tokens` 全绿 |
| **`W1-03c`（清理 `pixel` 图标包 `~9` 文件）** | 随 7 套皮肤彻底移除 `pixel` 图标包与 `pixelarticons` 依赖 | `packages/ui/src/icons/{icon-packs-meta.ts:3-9,32-33,packs.tsx:35-37,packs/pixel.ts,PixelCustomIcons.tsx,adapters.ts:137,icon-types.ts:9,icons.test.tsx}`；`packages/ui/src/appearance/IconPackSelectControl.tsx:66-73`；`packages/ui/package.json:32`；`apps/clipper/scripts/verify-bundles.ts:44-45` | `check:icons` + `check:knip` + `apps/clipper` 打包校验全绿 |

#### M1-C：3 套皮肤调色、Portal、Badge 与共享原语地基（`W1a/b/c` + `W2a`）

| 切片 | 包含工作项 | `HEAD` 精确证据与核心修复（严守新 DAG 锁） | 预估文件数 |
| :--- | :--- | :--- | :---: |
| **`W1a`** | **`W1-01`（修正后）+ `W1-04` + `W1-06`** | ① `inkade-skin.css:42-46,84-87,98-122` 与 `tokens-surfaces.css:25,53,67-168` 补齐 Sepia/`light-dimmed`/`dark-dimmed` 全部表面与 `--border-focus`（**严禁删 `control-ui.css:101,121`**，改用实测合规值；实测校准 `minimal` 深色及 `--warning`/`--success` 前景）；② **`linear/theme.css:30-56,102-128` 标准态保留冷灰并补齐 `--sidebar`/`--studio-ground`/`--sidebar-border`，仅 dimmed/sepia 接 `--inkade-surface-*`**，`linear/skin.css:9-76` 映射语义变量并把 `--linear-placeholder` 从 **2.60:1** 抬至合规；③ 移动端 `token-palettes.ts` + `mobile-editor-canvas.css` 统一 + `prepare:mobile-editor`；④ 桌面快记根路由主题同步 + `theme-init.js` 消冷启动黑闪 | ~14 |
| **`W1b`** | **`W1-02` + `W1-05` + `W1-07` + `W1-08`** | ① `overlay-scope-core.tsx:214-250`（**严守 `ui-dag-lib-boundary`，`lib/` 零反向 import**）+ `prose.css:22-41` 拆解变量作用域与画布涂底，消 12+ Sepia 浮层直角；`SelectPopup:189` & `SelectPopoverList:305` 改 `scrollbarGutter="stable"`；`RichMarkdownComposer:241` 继承外层 `paperMode`；② `packages/ui/package.json` 增 `./control-ui-clipper.css` export + `apps/clipper/scripts/build.ts:213-224` 同步 alias + 扩展接 Sepia；③ 5 处漏 `variant` Badge（图 13）+ `project-presenters.ts:24-47` 复用 `SEMANTIC_PALETTE`；④ `Initial version` 共享 i18n 映射覆盖 4 处（含 `InboxDigestDetailView.tsx:112,172,191`） | ~22 |
| **`W1c`** | **`W1-10a`（仅独立静态原语与静态图标色板）** | 仅清理**不涉及 M2/M3 结构重写**的硬编码色板：`copy-button.tsx:105`、`status-dot.tsx:17-18`（同步 `controls-hygiene.test.ts:450`）、`tag-pill.tsx:140-211`（去 `brightness-95`）、编辑器 11 处静态节点色（`OutlineMetaPortals`/`CalloutNodeView`/`SuggestionHunkCard` 等）、Library Pin 图标与 `SessionExitGuardDialog`（`AutonomyDial`/`TaskDualTrackSection`/`SpaceCollaborationTab`/`AgentLedgerRow` 推迟至各自结构切片一锅端，零返工） | ~24 |
| **`W2a`** | **`W2-01a` + `W2-03a` + `W2-04` + `W2-07a` + `W2-08a`（`packages/ui` 原语地基）** | ① 对齐 `SegmentedControl`（+ 提升 `SegmentedControlIndicator` 浅色对比度供 `AutonomyDial` 消费）、`SelectTrigger`、`DatePicker`/`TimePicker`（+补 `00:00–05:45`）、`ScrubInput`（草稿态修复多位数/负数键入 + 消 1px 抖动）、`StepperNumberInput`、`TagChipsInput`、`CopyableField`（8px 高差 + `useId`）、`HoldConfirmButton`、`Autocomplete` 高度断点与焦点环；② `ConfirmActionDialog.tsx:76-96` 包 `<AlertDialogPanel>` + `useId()`；`linear-popups.css:194` footer 对齐 `1.125rem`；`DrawerPopup` 补 `surface`/`paperSepia`；③ `packages/ui/src/primitives` 抽单一 `ColorSwatchPicker`（**严守 `editor-dag-reader-boundary`，绝不落 `composer/`/`article/`**）+ `SpaceIconPicker` 24 图标 i18n；④ 统一微胶囊三档契约（18px `xs`/20px `sm`/24px `md`） | ~28 |

---

### Milestone 2（M2）— 20 张实机截图 + D2/D3/D4/D5/D7 核心心流清零

> **M2 验收交付物**：用户提交的 20 张截图 + 筛选器 + 演示模式/Mermaid/Dark PDF/图谱配色/四端离线/Agent 诚实收口/双端日程与跨天拖拽/分层 QuickCapture 全部 100% 闭环，可直接整套演示验收。

| 切片 | 包含工作项 | 核心修改与源码证据（已去重撞车） | 预估文件数 |
| :--- | :--- | :--- | :---: |
| **`M2a`** | **`W2-02`（D7 双栏主从筛选器）** | `UnifiedFilterBuilder.tsx` + `UnifiedFilterChipsBar.tsx` + `InboxView.tsx:234`（**强制 `align="start"`**）+ `DocumentListView.tsx:374` + `TasksView.tsx:332`：实现 `min(420px,100vw-24px)` 双栏主从、跨维度直搜（`Space` 连选/`Enter` 选并清）、`allowExclude` 三态/右栏兼容、芯片值区原地改值 & 未知维度可删胶囊、复选框 ARIA、窄屏 Sheet 无 `autoFocus` | ~9 |
| **`M2b`** | **`W2-05` + `W2-06`（合并同改 `LibraryListRowItem`）+ `W2-08b` + `W2-09` + `W2-10`** | ① **单次改完 `LibraryListRowItem.tsx`（40–72 & 199–214）**：零流宽 Hover 浮层 + D3 仅 `waiting_input`/`failed` 极简红点 + 同步更新锁死旧断言测试；② 其余 9 处占流 Hover（`TaskItemRowActions`/`LibraryGridCard`/`TaskDetailSubtasksSection`/`InboxQueueRowItem`/`SidebarTagTree` 等）+ `space-tree-row` 零跳变；③ `DocumentHoverPreviewCard` Tag 降 `sm`（图 16，同步 test:108）；④ Hero 图标 `SpaceIcon hero` + 固定槽位（图 2，同步 `document-ui-craft.test.tsx:110-178`）；⑤ `DocumentStatusPicker`/`SchedulePresetPicker`/`ProjectsToolbar`/`TaskPriorityPicker` 语义图标（图 3） | ~26 |
| **`M2c`** | **`W1-09` + `W2-11` + `W2-12` + `W2-13`（编辑器、高亮、演示、Mermaid、PDF、图谱 Token）** | ① `ArticleEditor.tsx:182` 改 `[&>.ProseMirror]` + SpeakerNote `not-typeset` + 15 类 NodeView 统一单层选框（图 1）；② 主 mark 横向 padding、去重底线、`data-dimmed` 不灰正文、修 `.inkade-search-match` 特异性、双端四色变量统一（图 12，同步 `prepare:mobile-editor`）；③ `PresentationModal.tsx:271,318-328` 全屏/强模糊遮罩 + `paperSepia`；④ `mermaid-theme.ts` 消费宿主语义变量 + Sepia/Dimmed 缓存键 + PNG 底色；⑤ `PdfPageCanvas.tsx:133,246` 消 Dark 高亮洗白 + Sepia 底衬；⑥ `graph-theme.ts:22-38` 拆分暗化边/节点/正常边与选中高亮角色映射 | ~24 |
| **`M2d`** | **`W3-01` + `W3-02`（四端离线唯一仲裁 + 计数/空态口径）** | ① 四端离线/重连/降级全部收敛至 `SyncStatusPill` Popover（接 `handleRetryConnection`），移除 `GlobalStatusBannerHost` 常规态、`DocumentHeaderTitle`、`WorkspaceSidebar:112,154`、`TrashPage:575`、`MobileViewSwitcherDrawer:102`、移动页头及剪藏重复提示；修正 `SyncGuardBanners:58-67,321-364` 安全导出 vs 破坏重建按钮语义反转；② 修复批注（图 4）、里程碑（`ProjectMilestonesSection:169`）、收件箱队列（`InboxQueuePane:422`）三处筛选计数与空态，收件箱回复走 `InkadeInlineMarkdown` | ~22 |
| **`M2e`** | **`W3-03` + `W3-04`（D2 诚实化收口、分级保活、历史 `"interrupt"` 兼容与 MCP 拆分）** | ① 消 5 处 `@ @agent`（图 4）、删 `TaskDetailCommentsSection:212-245` 双控件、清用户可见废弃术语（**保留 `TokenScope` TS 类型**）与 `AuthLoadingSkeleton.tsx:44` 残余 `/threads`；② 实施 **D2 三级保活判据**（`watch` 严格 TTL+退出 `offline` / MCP 请求触活 / Hook `SessionEnd`+PID+30–60m 待命），无在线消费者隐藏 Steering/`@agent`、禁用 `TaskDelegateDialog:506` 确认并接入 `TaskDualTrackSection:160`（同步清其硬编码色）；③ **读侧保留历史 `"interrupt"` → `"queued"` 兼容**（`thread.ts:110-112`、`automation.ts:78-79`），仅下线 UI 切换与新写入；④ **保留 `get_thread_binding` 纯只读**，将 `consumeSteering` 拆入 `manage_thread_binding` 或 `consume_thread_steering`（过 `check:mcp-ssot`）；⑤ 清理演示 seed 假运行态（`scripts/fixtures/datasets/rich/{content-extras.ts:154-214,335-339,seed.ts:652-725}`、`scripts/fixtures/showcase/showcase-manifest.json:58-83,249-258,294-300`、`scripts/seed-showcase.ts:114-138,405-407`）；⑥ `InspectorLiveThreadCapsule:148-201` 补 `min-w-0` 去无上下文「收件箱」按钮 | ~26 |
| **`M2f`** | **`W3-05` + `W3-06` + `W3-07`（D5 防误触 + Web/Mobile 双端全天快捷编辑 + 跨天拖拽 Undo）** | ① `AgendaCalendarKernel:314` `selectMinDistance >= 10` + 消费指针事件 + 删 `AgendaCreatePopover:100` 重复时间（图 18）；② Web `AgendaTaskQuickEditor` + Mobile `MobileAgendaQuickSheet:80-89` 双端全天隐藏时长条/不预选时间、支持改期与切全天、单行属性 Pill（图 19）；③ 解锁 `durationEditable`、`handleEventResize` `allDay:true`、`resolveAgendaDropPatch` & `AgendaScheduleState` 补 `scheduledEndDate` + 左右拉手（图 20） | ~15 |
| **`M2g`** | **`W3-08`（D4 分层双轨任务创建 + 桌面 QuickCapture 统一）** | ① `TaskComposer.tsx:257` 将 `<Textarea>` 升为轻量无边框 `RichMarkdownComposer` + 尾部「↗ 展开完整捕获」按钮，服务 4 处行内连录 + 日程网格无边框微卡片（图 18）；② `quick-capture-types.ts:94-105` 补齐 `linkedDocumentId`/`dailyTaskMode`/`unscheduled` prefill；③ 桌面快记窗补 `data-tauri-drag-region`、重聚焦、冷启动拉 Sidecar、圆角与滚动自适应并复用 `QuickCapture` 表单与草稿持久化 | ~14 |

---

### Milestone 3（M3）— 全仓扩散 P1、表单排雷、反馈闭环与跨端长尾

> **M3 验收交付物**：扫清全站剩余工具栏微差、卡片留白、PowerTable/图谱/废纸篓/外部 Agent 页面、Schema 空转与 10 处表单裂痕、导航锚点、键盘菜单、吞错/Undo、Windows 零 `⌘`、桌面退出 flush 与四端枚举本地化。

| 切片 | 包含工作项 | 核心修改与源码证据 | 预估文件数 |
| :--- | :--- | :--- | :---: |
| **`M3a`** | **`W2-01b/c` + `W2-03b` + `W2-06b` + `W2-07b` + `W2-08b`** | 全站 25+ 页面工具栏高度齐平（Web/Editor/Clipper）、卡片/Popover 7 处分割线对称留白（图 10）、窄栏与固定宽度弹窗防溢（`AdeInlineActionMenu`/`TemplatePropertiesBuilder`/`SpacesSettings:103`/`SettingsModal` 窄网格）、划词条迁 `EditorPortal` + `OutlineTickScrubber` 热区 + 移动端触控热区、微胶囊收尾（`InkadeArtifactBlock`/`VoiceCaptureBar`/`ClipperPairCards`/`PublicSitesSection`） | ~32（若 >32 按 Web / Editor+Clipper 拆 2 片） |
| **`M3b`** | **`W2-14` + `W2-15` + `W3-12`（PowerTable / 图谱 / 废纸篓 / 外部 Agent / 看板）** | ① PowerTable 静默去每行重复「打开」列 + 固定列色对齐 + URL 铅笔图标/失焦脏比对/标签单删除热区/切视图重置列宽/客户端排序提示；② 废纸篓去重复锁定徽标与按钮墙；③ 图谱重排统一参数并重调 `relaxGraphNodeLabels`；④ `AutonomyDial` 降矩阵饱和度（消费 `W2a` 高对比滑块）+ `ConnectedAgentsAndGuardrailsSection:241-251` 每行红盾牌降级收口（对齐 `TokenListGroup`）；⑤ 任务看板周日重复选项修复 + `TasksBulkActionBar:153` 逻辑修复 | ~20 |
| **`M3c`** | **`W3-09` + `W3-10` + `W3-11`（Schema 接入 + 10 处表单裂痕 + 导航壳层完整性）** | ① `workspace-shell-store` 增全局 `openSpaceSchemaDialog` 合并双套 Schema 弹窗、接通侧边栏「字段 Schema」（图 11）、删项目抽屉重复按钮、修大纲无回调空转与临时节点兜底；② 删 `CreateProjectDialog` 重复空间/`testId`（图 14）+ 全部 10 处表单裂痕（含 `SignInView` 切 Tab 清错、上下文包、`ConflictResolutionDialog` 防切换丢草稿、AI 双保存条、`useIntelligenceSettings:254` P1 UI fail-open）；③ Side Peek & `@waiting` 补锚点、设置「打开整页」保分区、空间 Hub 4 Tab 归入 `<Tabs>`（同步清 `SpaceCollaborationTab` 硬编码色）、侧边栏 `badged` 活动判据、`TaskTrackingChip` 懒挂载、移动任务详情去重复项目胶囊 | ~32（按 Schema+表单 / 导航+壳层拆 2 片各 ~16） |
| **`M3d`** | **`W4-01` + `W4-02` + `W4-03` + `W4-04` + `W4-05`（引导、可逆确认、吞错清零、键盘菜单）** | ① 引导 `defaultCaptureLink` 改 `clip-url` + 404 面包屑/`AuthGate` 逃生/邀请页去 UUID 与重试/3 处伪空态；② 剪藏/Web/移动破坏性操作确认与 Undo 统一（含 `BackupImportPreviewPanel` pending 锁、移动强退 `.catch`、清缓存 `disabled`）；③ 清零大纲镜像吞错、复制静默、语音待办 mutation、拆卡只读提示、RAG/导入拖拽/音频重选、分享 >5 条提示；④ 清唯一 `window.confirm`（`workspace-tabs-store:114-120`）、`FloatingBulkActionBar` `--z-float-bar` 避 Toast、移动废纸篓即退 + 项目多选文档 + 写权限守卫；⑤ 自建菜单（`OutlineNodeActionMenu`/`DragHandleActionMenu`/`EditorContextMenu`/表格子菜单/`SelectPopoverList` `createOption`/`FilterChip` 计数）键盘闭环 | ~32（按 Web+Editor / Mobile+Clipper 拆 2 片各 ~16） |
| **`M3e`** | **`W4-06` + `W4-07` + `W4-09`（移动手势/窄屏 + 全端 OS 快捷键零 `⌘` + 原始枚举/ISO/ID 本地化）** | ① 移动隐藏手势显性化 + 360pt 窄屏 + `SettingsHubContent` 重复图标；② `KbdChordGroup` + `OutlineNodeActionMenu` + 全仓 i18n/Clipper Options 动态 OS 快捷键（Windows/Linux 零 `⌘`）；③ 剪藏 Options 脏守卫、Ollama 免密测试、HUD 对比度；④ 21 处硬编码英文/原始枚举/原始 ISO/内部 ID 兜底全接 `@inkade/i18n`（**复用 `packages/core` 常量集，严守 `check:domain-literals 0/0`**，同步清 `AgentLedgerRow`/`TokenRevealDialog` 色板） | ~34（按 OS快捷键+移动+剪藏 / 枚举本地化 拆 2 片各 ~17） |
| **`M3f`** | **`W4-08` + `W4-10`（桌面退出 flush 唯一协议 + 托盘路由修正 + 公开页/编辑阅读一致性）** | ① `apps/desktop/src-tauri/src/{lib.rs:262,267,285-294,351-354,396-399,sidecar/lifecycle.rs:316-384}`：托盘/Sidecar 报错本地化、待处理项与通知深链到 **`/inbox?tab=exceptions`**（严禁 `/threads`）、唯一化真退出前 WebView 脏草稿检查 + 同步队列 flush IPC 闭环；② 公开页 `svh`/去桌面死焦点/对齐分享与花园页、编辑↔阅读代码字号与 Mermaid 导出一致、PDF 缩放去重建 key、嵌入式 YAML Esc/取消 | ~15 |

---

## 五、Phase B — 独立产品增强池与门禁治理（W5 → W6）

> **边界**：不阻塞 M1–M3 上线；`W6-01`/`W6-02` 涉及 Tier G1 脚本，必须走独立 `INKADE_TASK_KIND=governance` PR。

### Wave 5（W5，5 项）— 产品体验增强池

| ID | 类别 | 内容与源码依据 | 验收方向 |
| :--- | :--- | :--- | :--- |
| **W5-01** | 桌面原生能力 | 全局快捷键冲突提示与改键（`lib.rs:250-265`）；macOS 原生菜单栏与 `Cmd+W` 语义对齐（`WorkspaceTabStrip.tsx:221`）；离线内置精简 woff2 字体子集（`tokens-base.css:2-4`）；`WorkspaceSwitcher` 阻塞补诊断直达 CTA | 快捷键可自定义且冲突有提示；无本地字体跨机一致 |
| **W5-02** | 设置中心 IA 与搜索 | 15 分区提炼高频入口、剥离桌面引导（`OfflineSyncSettings:327`）与重复 `AutonomyDial`（`TokensAndScopeSettings:111-126`）及重复恢复/模板入口；设置搜索补齐 4 个漏索引项、修 `account-sessions` 空态锚点、去 `.slice(0,8)` 静默截断 | 高频设置 2 次点击直达；设置搜索 100% 命中无漏项 |
| **W5-03** | 全仓空态升级 | 统一全仓 ~40 处 `EmptyState`（含 `LibraryBoardMode`/`LibraryHighlightsMode`/`ProjectsView`/`TrashListViews`/`BriefingsPanel`）为「标题 + 一句解释 + 1 主 CTA」并区分无数据与筛选为空 | 主页面空态均具备可执行 CTA |
| **W5-04** | 无障碍与微交互 | 全局 `aria-live`、`prefers-reduced-motion`、`ThinkingIndicator` 计时器移出 live region、`HoldConfirmButton` 去重复 `aria-label`、`OutlineMetaPortals`/`LocalGraphCanvas`/`OutlineTriggerPopover`/`OutlineMirrorDialog`/`InkadeViewTable`（`aria-sort`）语义补齐、`Autocomplete`/`PreviewCard` 入场动画、`StreamText` ref 稳定化、`TagChipsInput` 防双 `##` | axe 关键页面零严重项；读屏不刷屏；全站键盘可达 |
| **W5-05** | 图谱低数据与 PowerTable 精修 | 知识图谱 2–6 节点居中自适应布局（防甩对角）、工具栏 `+ / -` 缩放、空态 CTA、窄屏 `sigmaOptions` 响应式与 tag 可清除、`GraphNodeDrawer` 补 Esc 与防撞图例；PowerTable「更新于」同日/同桶区分度与本地化完整时间 tooltip；`DailyHeaderMenu` 防连点、`InspectorOutlineTab` 截断计数、`ReaderTocRail` H1 边距 | 低数据图谱美观可缩放；表格时间一眼可辨 |

### Wave 6（W6，4 项）— 独立门禁固化与性能验收（`W6-01`/`W6-02` 为 `governance` PR）

| ID | 治理内容 | 验收标准 |
| :--- | :--- | :--- |
| **W6-01** | 新增 ESLint / 静态防回归守卫（`eslint.config.mjs` / `scripts/check-*` / `scripts/lib/*`）：禁非白名单硬编码 Tailwind 色板与 `text-destructive` 误用、禁 `window.confirm`、禁 `opacity-0` 占流 hover、禁新增裸 `<Textarea>` 任务表单、增 `EnumOptionPicker` 多枚举图标唯一性单测 | `bun run lint` + `bun run check:static` 全绿（只收紧棘轮） |
| **W6-02** | 扩展 `check:i18n` 与文案巡检覆盖 Web / Mobile / Clipper / Desktop 的英文枚举、废弃术语（用户可见文案中的 `TokenScope`/`Bridge`/`宿主`/`/threads`）、`⌘` 硬编码及反置键名（`collapseResolved`/`expandResolved`） | `zh-CN` / `en-US` 100% 对称，新增零违规 |
| **W6-03** | 全量复核 `docs/ui-baseline/` 四端基线资产完整性（各 UI 子切片已随手更新对应项，此处做全量终审归档） | 3 套皮肤 × 4 外观、272px 窄栏、双栏筛选器、移动 5 屏、剪藏基线全齐 |
| **W6-04** | 性能预算回归终验：独占运行 `perf-1000-docs.test.ts` 与全量 `bun run test` | 性能预算单测全部达标，零回归 |

---

## 六、每切片必跑 DoD 与五大运行时/兼容验收硬闸

### 6.1 单切片 DoD（每个 `<=35` 文件子切片合流前必检）
1. **代码与类型**：`bun run lint:changed && bun run typecheck && bun run test`（改跨文件/CSS 时补跑 `bun run lint`）。
2. **定向静态门禁**：
   - 改 CSS/皮肤/主题：`bun run check:css-tokens && bun run check:motion && bun run check:licenses`
   - 改 `packages/ui` / `packages/editor` / `editor-host`：`bun run check:deps && bun run check:knip`
   - 改 MCP 工具/枚举：`bun run check:mcp-ssot && bun run check:domain-literals --strict`
   - 改移动路由/编辑器：`bun run check:health:strict && bun run prepare:mobile-editor && bun run verify:native-plugins`
   - 改文案：`bun run check:i18n`
   - 每切片最后均跑 `bun run check:diff-budget` 与 `bun run check:protected-paths`；改 UI 必同步更新受影响的 `docs/ui-baseline/` 条目。
3. **锁死旧行为测试同步更新清单（严禁删测）**：`DocumentHoverPreviewCard.test.tsx:108`、`LibraryListRowItem.test.tsx:134-140`、`library-wave3a-diffusion.test.tsx:49-88`、`document-ui-craft.test.tsx:110-178`、`skin.test.tsx:65-75,529,539`、`appearance-tokens.test.ts:159`、`AgendaEventPopover.test.tsx:371-434`、`controls-hygiene.test.ts:450`、`composites.test.tsx:273-277`、`icons.test.tsx`、以及 5 个 `e2e/*.spec.ts`。

### 6.2 五大运行时与向后兼容硬闸（M1 / M2 / M3 收口必过）
- [ ] **闸 1 · `verify-inkade` 真实隔离端到端实跑**（真实 Bun + SQLite/FTS5 + Web SPA + CLI）：验证邀请切工作区零跨工作区缓存残留；真实 `inkade hook` 静默 6 分钟不误杀 Steering/委派；无在线宿主时 `TaskDelegateDialog` 确认禁用；日程单击空白不弹窗、`>=10px` 拖拽新建、跨天拉伸与 Undo 闭环；D7 双栏筛选器在 1440px 资料库、272px 收件箱左栏（`align="start"`）及 375px 移动端零越界遮挡。
- [ ] **闸 2 · `e2e/a11y-contrast-gates.spec.ts` 3×4 全皮肤对比度矩阵**：真实 Chromium 计算样式下，`inkade / minimal / linear` × `light / light-dimmed / dark / dark-dimmed / sepia` 所有危险/状态按钮、Badge、placeholder 与打开态 `QuickCaptureDrawer` 对比度均 `>= 4.5:1`。
- [ ] **闸 3 · `e2e/clipper-extension.spec.ts` 宿主页热键间谍 E2E**：注入全局 `keydown` 间谍模拟 GitHub/YouTube，验证 Reader 开启时 `j/k/t/a` 零穿透且 Tab 焦点不逃逸。
- [ ] **闸 4 · 桌面与移动原生冒烟**：Desktop 跑 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` + `bun run build:desktop`（含 `CloseRequested` 藏托盘与退出 flush 集成测试）；Mobile 跑 `bun run prepare:mobile-editor && bun run verify:native-plugins && bun run test:mobile:android-smoke`。
- [ ] **闸 5 · 向后兼容迁移单测**：① `mapThreadBindingRow`（`automation.ts:78-79`）与 Sync V4 解码含历史 `"mode":"interrupt"` 的旧 JSON 断言数据完整保留并折算为 `"queued"`（绝不返回 `[]`）；② 7 个已删皮肤名在 Web 冷启动 + `rehydrate()`（内存态为 `"linear"` 时）、Server `preferences-service` 及 Clipper `chrome.storage` 均平滑回落 `"inkade"`。
- [ ] **终闸**：`bun run lint && bun run typecheck && bun run test && bun run check:static` 全绿，且独占运行 `perf-1000-docs.test.ts` 零性能回归。

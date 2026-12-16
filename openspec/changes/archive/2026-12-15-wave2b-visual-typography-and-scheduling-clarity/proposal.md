# Proposal

## Why

Inkade 宏观视觉骨架与 10 套皮肤隔离体系已经稳定，原生移动端也已具备无蚂蚁字的密度阶梯，但 Web 端微观排版缺乏统一标准（实测存在 97 处 `text-[10px]` 与 3 处 `text-[9px]`，另 `@inkade/ui` 有 2 处）、待办列表与看板在同组内重复刷日期与状态、日程拖过截止日缺乏越期提示、命令面板 hybrid 语义搜索因未透传取消信号导致旧失败 Toast 污染新查询，且 `1440` 断点尚有一处私有硬编码未纳入共享真源与 ESLint 守卫。本变更专注收紧 Web 微观视觉基准与高频调度降噪，零数据库与后端改动。

## What Changes

- **L1 微观排版阶梯与每行色点预算**：
  - 在 `packages/ui/src/theme/tokens.css` 补齐区分“阅读态（16px / 行高 1.75）”与“调度态（主标题 13.5–14px / 次信息 12px / 等宽数字 11–12px）”的 L1 密度令牌（严禁写进 skin CSS），分模块清理 Web 与 `@inkade/ui` 的 `text-[10px]` 蚂蚁字并对 3 处 `9px` 逐一审定。
  - 实施每行色点预算：待办与列表默认退为灰阶/轮廓，品牌色仅用于当前操作与焦点，异常才用语义色，确保 10 套皮肤亮暗双主题对比度门禁全通过。
- **高频调度降噪（6.1 + T2）**：
  - 待办清单与看板在同日/同状态分组内隐藏重复的日期与状态胶囊（跨日/混排自动恢复），长标题支持两行并同步更新虚拟列表 `estimateSize`，防止重叠或滚动跳动。
  - 保持现有排期 patch 仅改 `scheduledDate` 不触碰 `dueDate` 的契约，在拖动或快捷排期越过截止日时展示清晰的独立越期提醒。
- **命令面板 hybrid 竞态修复（K1）**：
  - 为 hybrid 语义搜索透传 `AbortSignal`，将错误态与 Toast 副作用移出 `queryFn`，在 hook 层加入查询身份 stale guard，防止旧请求晚失败污染当前选中上下文（沿用现役 `Daily` `excerpt` 与命令/内容分组）。
- **`1440` 共享断点收敛与 ESLint 守护（5.2）**：
  - 在 `INKADE_BREAKPOINTS` / `INKADE_MEDIA_QUERIES` 补齐 `1440` 键，收敛全仓唯一硬编码点 `WorkspaceLayout.tsx:195`，并新增架构 ESLint 规则防止私写媒体查询断点回潮。

## Capabilities

### New Capabilities

- `micro-typography-and-breakpoints`: L1 阅读/调度双密度排版令牌、Web 蚂蚁字治理、每行色点预算，以及 `1440` 共享断点收敛与静态守护。
- `task-scheduling-clarity`: 待办清单与看板同组重复元信息去噪、两行长标题行高一致性，以及拖动/快捷排期越过截止日时的独立越期提醒。
- `command-palette-search-stability`: 命令面板 hybrid 搜索的请求取消与过期响应隔离，确保旧查询失败或迟到响应不污染当前搜索结果与提示状态。

### Modified Capabilities

<!-- None: 沿用现有 layout-craft / a11y-contrast / anchored-drag-and-drop / enterprise-agenda-calendar 契约，不破坏排期 patch 形状或顶栏几何不变式。 -->

## Impact

- **Affected Packages & Apps**：
  - `packages/ui`：`src/theme/tokens.css`、`src/lib/breakpoints.ts`、`src/composites/KbdChordGroup.tsx`、`src/control-ui/adapters/inkade-button.tsx`。
  - `apps/web`：`components/shell/WorkspaceLayout.tsx`、`features/tasks/{TasksVirtualList,tasks-list-rows,useAgendaDragDrop}`、`features/tasks/components/{TaskMetaBadges,TasksBoardColumn}.tsx`、`components/command-palette/{command-filters,useCommandPaletteSearch}.ts` 及分模块清理 `text-[10px]`（`agenda` / `inbox` / `docs/inspector` 等）。
  - `scripts/eslint-plugins/architecture/rules-layout.ts`：新增共享断点白名单守卫。
  - `packages/i18n`：`zh-CN` / `en-US` 双语补充排期越期提醒文案。
- **V3 隔离与零后端依赖**：**零服务端代码改动、零 DB DDL 改动、零 Sync 协议改动**，不依赖主分支 V3.2 合入即可启动，可与包 A 并行推进。

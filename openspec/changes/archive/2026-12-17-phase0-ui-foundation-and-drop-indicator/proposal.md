# Proposal

## Why

Web 与 Editor 的共享 UI 底盘存在多处跨模块高杠杆系统性缺陷：`MenuSubPopup` 默认向下遮挡、`Button` 把 `outline` 与 `secondary` 映射到完全同构的视觉样式、`ScrollArea` 未按纵向锁轴分级开启 `scrollbarGutter`、`Solar` 图标未传 `size` 时退化为 `24px` 回退、`Spinner` 偏心溢出、`DatePicker` 三档尺寸与同排表单脱节，以及全仓 8 处拖拽落点指示线分裂。在推进任何业务或 Agent 信息架构改造前，先统一修平 `@inkade/ui` 与跨包基础原语，可一次性消除全仓约 40% 的跨模块视觉与交互缺陷，且与后续波次零返工。

## What Changes

- **前置独立收口**：在 Phase 0 开工前，将当前工作树已验证的 SW 错误边界一键激活与 Token 模式 403 静音两项独立修复单独提交至本地 `main`（绝不触碰无关 `openspec/` 变更项）。
- **浮层与 Portal 契约收口**：修复 `MenuSubPopup` 默认 `side="inline-end"`、`align="start"` 与 `MenuPopup` 默认 `align="start"`、`sideOffset=6`；补齐 `PreviewCardPopup`/`AutocompletePopup` 定位与碰撞属性透传；在 `packages/ui/src/lib/overlay-scope.tsx` 统一下发 `DEFAULT_COLLISION_PADDING = 12`；修正 `TooltipContent` `portalProps` 透传；为无 Trigger 的受控弹窗（`ShellDialogsRegistry`、`ConfirmActionDialog`）补齐显式 `anchor` 或外层 `InkadePaperScopeProvider`。
- **按钮、标签、表单与空态视觉契约修复（B2 / M2 修订）**：
  - `Button` 保留 `VARIANT_MAP` 输出的 `data-variant="surface"` 与 `data-tone="neutral"`（保护 `controls-hygiene.test.ts` 与全部 10 套皮肤），同时新增 `data-inkade-variant="outline" | "secondary"` 差分视觉令牌；
  - `Empty`/`EmptyState` 互斥化密度与虚线表面映射，确保 `surface="dashed"` 不再覆盖 `density="compact"` 的 `py-6`；
  - 修复 `TagPill(neutral + active + clickable)` 叠加 `hover:bg-muted` 悬停反白，改为加深三元态；
  - 清理 `DialogPopup` 冗余定位与 `DialogFooter(bare)` 失效契约、收紧 `Card(surface="embedded")` padding、清零 `InputGroup` 内层重复 `padding-inline`、保留 `ScrubInput` `data-inkade-field="surface"`、为 `WorkspacePaginationFooter` 补齐 `py-2`；
  - 将 `DatePicker`（`packages/ui/src/control-ui/adapters/inkade-calendar.tsx`）`xs` / `sm` / `default` 全三档对齐桌面压缩高度，并核查 `TaskDualTrackSection` 等手写 `h-7` 调用点且尊重 `optional-select.test.tsx` 显式覆盖断言。
- **滚动条安全槽位分级开启（B2 修订）**：`ScrollArea` 仅在纯垂直场景（`lockAxis="x"` 或显式声明 `scrollbarGutter="stable"`）开启稳定右侧槽位，避免未锁轴时 `@ctrl-ui/react` 底部出现 8px 横向死白；批量为纯垂直工作区容器补齐 `lockAxis="x"` + `scrollbarGutter="stable"`；对窄下拉、`apps/clipper/src/ui/popup.tsx` 与嵌套内层滚区显式声明 `scrollbarGutter="auto"`；替换或加固 `TimePicker`、`BoardLane`、`TagChipsInput`、`AgendaBacklogSection` 的裸滚动容器。
- **Spinner 居中 + Solar 图标去 24px 内联回退（B2 修订）**：`inkade-spinner.tsx` 强制居中与 `[&>[data-slot=indicator]]:size-full` 并对齐调用方；移除 `SolarCustomIcons.tsx` 的 `fontSize: "var(--solar-size, 24px)"` 内联样式，保持 `width="1em" height="1em"` HTML 属性态并核验 `adaptSolarIcon` 未传 `size` 时不输出内联样式，确保 Tailwind `size-*` 与 `--cui-button-icon` 保持最高样式优先级；保留 `linear`/`windows-98`/`xp` 皮肤自身 `--cui-button-icon` 比例，清理 `inkade-skin.css` 与 `control-ui-base.css` 阶梯冲突并限定 `SVG_CLASSES` `-mx-0.5` 仅作用于直接子 SVG。
- **统一两端圆点排序插入线 + Linear 同源 1.5px 柔光渐隐分栏手柄**：在 `packages/ui/src/theme/tokens-base.css` 与 `prose.css` 统一 `.inkade-drop-indicator[data-orientation="horizontal" | "vertical"]`（2px 主色线 + 6px 两端圆点 `●━━━●`），导出 `<DropIndicator />`，下线 `board-drop-indicator.tsx` 与孤儿 `.inkade-block-drop-indicator`，完成全仓 8 处排序落点替换；同时移除 `ResizeHandle` 的厚重 6 点圆角药丸，将 `ResizeHandle` 与分栏 `ResizableHandle` 升级为 1.5px 全高两端渐隐底轨（`.inkade-resize-rail`）+ 200% 高度 GPU `translate3d` 柔和二次曲线追光（`.inkade-resize-sheen`，悬停防掠过微延迟、拖拽柔和提亮、键盘聚焦自动居中）。

### Wave Dependencies & Boundaries

- **前置依赖**：无（本总计划第 0 波，为后续 Phase 1–4 提供统一 UI 原语、拖拽指示器与表单高度基线）。
- **下游阻塞**：Phase 2（IA 大减法与 `/inbox`/Diff 骨架/滚动）、Phase 3（日程交互、`SegmentedControl` 与 `DatePicker` 高度对齐）、Phase 4（全站表单与错态/骨架抛光）均消费本波产出的原语契约。
- **禁止越界范围（Non-Goals）**：不修改后端 DB/Service/Sync 状态机（归属 Phase 1），不删除 `/threads` 或修改业务工作区信息架构（归属 Phase 2），不修改 FullCalendar 事件投影与 SDK 乐观更新（归属 Phase 3），不重组设置页或修改全局错误人话化（归属 Phase 4），不实现 Phase 5 延后的 `G1/G2/G3` 原生能力。

## Capabilities

### New Capabilities

- （无）

### Modified Capabilities

- `ui-portal-craft-and-pickers`: 补充 `MenuPopup`/`MenuSubPopup` 方向与边距、碰撞属性透传、`DEFAULT_COLLISION_PADDING = 12`、`TooltipContent` `portalProps`、受控弹窗 `anchor`/Paper 作用域、`DatePicker` 三档桌面高度以及 `ScrollArea` 按 `lockAxis="x"` 分级稳定槽位契约。
- `ui-badge-tab-and-button-consolidation`: 明确 `Button` 保留 `data-variant="surface"` 并以 `data-inkade-variant="outline" | "secondary"` 差分视觉、`TagPill(neutral + active)` 悬停加深态、`Solar` 去内联 `24px` 样式保留属性态、三档图标比例与 `Spinner` 居中契约。
- `ui-feedback-selector-and-surface-consolidation`: 补充 `Empty` `compact + dashed` 互斥规则、`DialogPopup`/`Card(embedded)`/`InputGroup`/`ScrubInput`/`WorkspacePaginationFooter` 表面与内边距契约。
- `anchored-drag-and-drop`: 将全仓 8 处排序插入线统一为 `@inkade/ui` 两端圆点原语（`.inkade-drop-indicator` + `<DropIndicator />` + `TipTap` Dropcursor + `SchemaFieldRow` 前/后插入），并将分栏 `ResizeHandle` / `ResizableHandle` 命中态升级为去掉 6 点药丸的 1.5px 柔光渐隐追光导轨。

## Impact

- **受影响代码**：`packages/ui/src/control-ui/adapters/{inkade-button,inkade-menu,inkade-popover,inkade-tooltip,inkade-select,inkade-context-menu,inkade-scroll-area,inkade-spinner,inkade-empty,inkade-dialog,inkade-card,inkade-input,inkade-calendar}.tsx`、`packages/ui/src/primitives/{preview-card,autocomplete,tag-pill,scrub-input,drop-indicator,resize-handle}.tsx`、`packages/ui/src/composites/{EmptyState,SelectPopoverList,TagChipsInput}.tsx`、`packages/ui/src/lib/overlay-scope.tsx`、`packages/ui/src/icons/{adapters,SolarCustomIcons}.ts*`、`packages/ui/src/control-ui/{control-ui,control-ui-base}.css`、`packages/ui/src/theme/{tokens-base,inkade-skin,prose}.css`；`packages/editor/src/outline/outline-editor/{OutlineItemNodeView,outline-item-dnd}.ts`；`apps/web/src/**`（`ShellDialogsRegistry`、`ConfirmActionDialog`、`WorkspaceLayout`、`WorkspacePaginationFooter`、纯垂直滚动容器、8 处排序落点接入点、Spinner 调用方）与 `apps/clipper/src/ui/popup.tsx`。
- **受影响门禁与构建产物**：`controls-hygiene.test.ts`、`optional-select.test.tsx`、`inkade-calendar.test.tsx`、`check:static`（含 `check:css-tokens`、`check:icons`、`check:knip`、`check:deps`）、`prepare:mobile-editor` + `verify:mobile-editor` 与 Clipper bundle 预算校验。

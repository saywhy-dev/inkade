# Spec Delta

## MODIFIED Requirements

### Requirement: 3C-1 徽章、标签、状态点与计数角标单一原语
系统 SHALL 在 `@inkade/ui` 提供完整的状态点（`StatusDot`）与筛选胶囊（`FilterChip`）原语，业务代码中的状态/计数胶囊 SHALL 统一使用 `Badge`、标签统一使用 `TagPill`、属性选项统一使用 `PropertyOptionPill`；`TagPill` 在 `tone="neutral"` 且可点击的激活态下 MUST 在悬停时加深而非反白。

#### Scenario: 在列表、表格、侧栏与文档头渲染标签、状态点与计数角标
- **WHEN** 用户浏览 Tasks、Library Table、Inspector、Agents 与 Connect AI 页面
- **THEN** 所有标签均通过 `TagPill` 渲染，状态圆点与数字角标采用统一尺寸档位与圆角，不再出现同行圆角与高度参差不齐的手写伪胶囊

#### Scenario: 悬停已激活的中性 TagPill
- **WHEN** 用户在浅色或深色主题下悬停一个 `tone="neutral"`、`active={true}` 且可点击的 `TagPill`
- **THEN** 标签背景与边框呈现明确的悬停加深反馈，不出现比静止态更浅的反白挖洞现象

## ADDED Requirements

### Requirement: Surface Button Variant Differentiation Without Breaking Skin Contracts
`Button` SHALL preserve `data-variant="surface"` and `data-tone="neutral"` for skin compatibility while emitting a distinct variant attribute (`data-inkade-variant`) so `outline` (transparent background with crisp border) and `secondary` (solid secondary fill with soft rim) remain visually distinguishable across all 10 skins and `aria-pressed` states, with `-mx-0.5` scoped solely to direct child SVGs.

#### Scenario: Comparing outline and secondary buttons across all 10 skins
- **WHEN** `Button` renders `variant="outline"` beside `variant="secondary"` (including active or `aria-pressed` controls) in light or dark mode across all 10 Inkade skins
- **THEN** both preserve `data-variant="surface"` and `data-tone="neutral"`, while `outline` displays a transparent bordered surface and `secondary` displays a distinct filled surface with legible contrast

### Requirement: Non-Inline Icon Scaling and Centered Spinner Geometry
Solar icon adapters and custom Solar icons without an explicit `size` prop SHALL omit inline `24px` or `width`/`height` style attributes and expose only `1em` SVG sizing attributes so Tailwind `size-*` classes and theme button icon variables govern scale; `Spinner` SHALL center its indicator and size nested SVG indicators to match the outer box.

#### Scenario: Rendering Solar icons and Spinner across compact and large containers
- **WHEN** a Solar icon without `size` renders inside `size-3`, `size-3.5`, or `Button`, and when `Spinner` renders inside `size-2.5`, `size-3`, or `size-5` wrappers
- **THEN** the Solar icon scales cleanly to its container or `--cui-button-icon` instead of falling back to `24px`, and `Spinner` stays centered inside its container without bottom-right clipping

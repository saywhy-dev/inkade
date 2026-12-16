# Pkg A · 手机端视觉底座、全局导航减噪、设置重构与退役 `/shell`

## Why

对原生移动端 `apps/mobile` 全量 12 条路由、主题 Token 与真机截图的系统审计显示，移动端在多轮功能叠加后已积累显著的视觉与信息架构债务：

1. **视觉层次扁平且主调失焦**：`apps/mobile/src/theme/token-palettes.ts` 与 `packages/editor-host/src/mobile-editor-canvas.css` 将暗色画布压至近纯黑 `#0B0C0E`（易产生白字光晕、与卡片拉不开层次），亮色列表与设置页通篇白底画灰线缺少分组秩序；默认 `mono` 强调色落回通用蓝 `#2563EB`，又与 `DailySevenDayStrip` 的亮红 `#CE4035` 形成红蓝撞色。
2. **主 Tab 控件叠罗汉与底栏双叠**：5 个核心页全部常驻全宽 `MobileSearchTrigger`，其中 Daily/Inbox/Threads 还在顶栏重复放放大镜；Daily 与 Tasks 顶栏缺失设置入口；Library 顶部堆叠 5 层控件（~240dp）且残留早已独立成主 Tab 的重复 `tasks` 视图；Daily 的 `DailyQuickAppendDock` 直接叠压在 `FloatingCapsuleTabBar` 上方吃掉 ~130dp 首屏空间。
3. **设置页长卷与 `/shell` 幽灵页严重割裂**：`settings.tsx` 将 5 大板块平铺成 3 屏长卷且未暴露底层已支持的 `readerFont`（阅读字体族）与语言切换；`SyncSettingsSection` 的死信队列仅是不可点静态数字，真正的 `DeadLetterQueueSection` 与清空本地缓存藏在遗留的 `/shell` 弹窗里，同时 `/shell` 又重复实现了连接、同步、触觉与离线搜索。

本变更包作为手机端三阶段大改造的 **第一阶段（Pkg A）**，先夯实视觉底座、清理全局导航与结构债、重构设置中心，为后续 Pkg B（文档读写与编辑器大升级，替代原 `wave4-mobile-editor-reading-ergonomics`）和 Pkg C（二级流程闭环精修）提供干净统一的原生底座，避免后续视觉与结构返工。

## What Changes

- **视觉底座与克制墨黑主调**：
  - 升级 `MobileBorderlessTokens` 为 4 阶暖炭灰暗色层级（`#111215` → `#141518` → `#1C1E24` → `#252830`）与 Light Inset Grouped 分组底色（`groupedCanvas: "#F4F5F7"` + `#FFFFFF` 内嵌卡片），并同步 `packages/editor-host/src/mobile-editor-canvas.css` 保持 0-Delta-E 暗色一致。
  - 将默认 `mono` 强调色由通用蓝 `#2563EB` / `#60A5FA` 升级为克制墨黑主调（Light `#1F2937` / Dark `#F3F4F6`），并消除 `DailySevenDayStrip` 的红蓝撞色。
- **全局导航减噪与单层底栏**：
  - 统一 4 主 Tab（Daily / Tasks / Inbox / Library）与 Threads 顶栏为一致的 `[搜索, 设置]` 右上角双槽，撤销 5 处常驻全宽 `MobileSearchTrigger`（并清理死导出），将首屏主要空间还给内容。
  - 消除 Daily 底部双栏叠压：Daily 常态启用与其余 Tab 一致的单层底栏 + 圆形玻璃 `+` 捕获入口，点击 `+` 呼出贴合键盘的轻量内联快速追加浮层。
  - 移除 Library 中重复的 `tasks` 子视图（收敛为 `documents | projects | highlights | trash` 4 视图），压缩顶部筛选层级至最多 2 行。
- **设置中心分组重构与能力补齐**：
  - 将 `settings.tsx` 重构为 Craft/Bear 风格的 Inset Grouped 导航 Hub（顶部工作区身份卡 + 4 组圆角菜单行，右侧展示实时摘要值 + 串行下钻抽屉）。
  - 补齐手机端缺失的 `readerFont`（无衬线/衬线/等宽）阅读字体设置与 `zh-CN` / `en-US` 界面语言切换；升级表面选择器为可视化微缩设备预览卡。
  - 建立统一的「同步与离线健康」子视图，收口网络/同步遥测、冲突解决、`DeadLetterQueueSection`（重试/复制/丢弃）、协议失配恢复与长按清空本地缓存。
- **彻底退役 `/shell` 幽灵页（零兼容策略）**：
  - 删除 `apps/mobile/app/shell.tsx`、`apps/mobile/src/features/shell-modal/**` 与孤立组件 `apps/mobile/src/components/MobileShellPrimitives.tsx`。
  - 迁移全部调用方（`InboxSyncPanel`、`TabsStatusBanners`、`_layout.tsx`、`deep-link-mapper.ts`、`+native-intent.tsx`），`inkade://shell` 直接路由至 `/settings?section=sync`。

## Capabilities

### New Capabilities

- `mobile-visual-and-navigation-foundation`: 原生移动端 4 阶暖炭灰与分组表面视觉底座、默认克制墨黑主调、4 主 Tab 统一顶栏与单层底栏架构、分组下钻式 Settings Hub（含字体/语言/同步健康与死信管理），以及 `/shell` 遗留壳层退役。

### Modified Capabilities

<!-- None: 聚焦 apps/mobile 与 editor-host 暗色表面 CSS 对齐，不修改服务端协议或数据库结构。 -->

## Impact

- **Affected Packages & Apps**：
  - `apps/mobile`：`src/theme/{token-types,token-palettes,tokens.test}.ts`、`app/{_layout,+native-intent,settings,threads}.tsx`、`app/(tabs)/{_layout,daily,inbox,library}.tsx`、`src/shell/{tab-fab-visibility,deep-link-mapper}.ts`、`src/features/{daily,tasks,inbox,library,settings,threads}/**`、`src/components/native/**`、删除 `app/shell.tsx` / `src/features/shell-modal/**` / `src/components/MobileShellPrimitives.tsx` / `src/components/native/MobileSearchTrigger.tsx`
  - `packages/editor-host`：`src/mobile-editor-canvas.css`（同步暖炭灰暗色与代码块表面色）及同步后的 `apps/mobile/assets/web-dist`
  - `packages/i18n`：`src/locales/{zh-CN,en-US}/mobile.ts`（100% 双语 key 对称）
- **零 DB DDL / 零 Sync V3 协议变更 / 零新增第三方依赖**。
- 严格遵守 `apps/mobile/app/** <= 220L` 路由壳红线、`inkade-arch/no-raw-mobile-palette-tokens`、`check:knip` 零死导出、`check:i18n` 双语对称、`verify:mobile-editor` 与全量覆盖率棘轮。
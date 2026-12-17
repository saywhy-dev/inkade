# mobile-native-navigation Specification

## Purpose

确立原生移动端以高频工作流为核心的四格一级底栏（今日、待办、收件箱、知识库），确保待办页保留悬浮快记、兼容既有深链，并在线程退居次级入口后依然可靠传递等待与失败提醒。

## Requirements

### Requirement: A1 原生四格一级导航扶正待办
原生移动端底部一级导航 SHALL 固定展示今日、待办、收件箱与知识库四项及悬浮快记按钮；进入待办主标签页时 MUST 保持顶部主视图风格且不展示返回上级按钮，同时继续显示悬浮快记入口，且既有任务深链与旧线程深链 SHALL 分别精准落入待办实体或收件箱 `/inbox`（不再跳转已拆除的 `/threads`）。

#### Scenario: 从底部主导航切换至待办并触发快记
- **WHEN** 用户在原生移动端点击底部导航中的“待办”标签页
- **THEN** 界面直接呈现原生待办主视图且无误导性的“返回资料库”返回按钮，底部激活态高亮“待办”且悬浮“+ 快记”按钮保持可见可用

#### Scenario: 旧任务与线程深链兼容
- **WHEN** 系统通过既有任务深链或旧 `/threads` 外部深链唤起 Web、Mobile 或 Desktop
- **THEN** 任务深链直接定位指定任务（含 `?taskId=`），旧线程深链重定向收口至 `/inbox` 或实体原位，不落入已拆除的 `/threads` 空壳页

### Requirement: A2 线程异常提醒无损承接
原生端与 Web 端 SHALL 将等待用户输入、并发冲突以及执行失败的外部会话提醒统一承接至收件箱角标、顶部状态横幅或命令面板待处理组，点击后直接进入 `/inbox` 对应异常项或所属实体详情（不再跳转 `/threads`）。

#### Scenario: Agent 任务失败或等待回复
- **WHEN** 后台有一个运行失败或等待回复的外部会话到达，用户点击顶部异常横幅、抽屉动态入口或命令面板等待项
- **THEN** 系统直接跳转至 `/inbox`（如 `?tab=digest` 或对应异常条目）或关联实体原位并定位详情，不丢失选中上下文

### Requirement: Zero-Compatibility Removal of Threads Workbench and Engineering Jargon
Web and Mobile SHALL delete `/threads`, `ConnectAiPage.tsx`, `/connect` redirects, `"threads"` navigation IDs, `G T`/`G C` shortcuts, and `onOpenThreads` callbacks (retaining `pages/connect-ai/*` for Settings), replacing engineering jargon (`AdeThreadBinding`, `ADE`, `Lease`, `Unbind`, `Deep Link`) across i18n with mutually exclusive `Stop` and `Remove` actions.

#### Scenario: Navigating removed routes or reading user-facing session actions
- **WHEN** a user opens workspace navigation, command palette, or active/completed external session menus across Web and Mobile
- **THEN** no `/threads` entry, `AdeThreadBinding`/`ADE`/`租约`/`解除绑定`/`Deep Link` term, or redundant `ConnectAiPage` route exists, active sessions offer `Stop`, and finished sessions offer `Remove`

#### Scenario: Pages reusing connect-ai widgets remain intact during Phase 2
- **WHEN** `IntegrationsSettings` renders shared `ContextPackPreviewPanel` from `pages/connect-ai/` after deleting `ConnectAiPage.tsx`
- **THEN** Workspace Settings Integrations loads cleanly with zero broken imports or dead exports

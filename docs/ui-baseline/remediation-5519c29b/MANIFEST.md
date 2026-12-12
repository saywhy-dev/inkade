# 5519c29b 修复后复验对比图清单

[整改计划（29/29 已勾选）](../review-5519c29b/REMEDIATION-PLAN.md) · [原始审查截图（未改动）](../review-5519c29b/MANIFEST.md) · [原始报告](../review-5519c29b/Inkade-Review.md)

本目录独立保存 `fix/review-5519c29b-remediation` 分支（基于 `main@8576008d`）修复后的真实运行对照图，严格与 `review-5519c29b/` 原始审查证据隔离，未覆盖任何历史文件。

| 文件 | 对应缺陷 | 运行载体 | 关键实测结论 |
|---|---|---|---|
| [p0-01-session-exit-guard.png](./p0-01-session-exit-guard.png) | [P0-01](../review-5519c29b/REMEDIATION-PLAN.md#p0-01) | Chromium Web SPA（1440×900） | 存在离线待发 outbox 时点击退出登录被 `SessionExitGuardDialog` 拦截，丢弃按钮未勾选前禁用，取消后 token/副本/outbox 零丢失 |
| [p0-02-clipper-connection-guard.png](./p0-02-clipper-connection-guard.png) | [P0-02](../review-5519c29b/REMEDIATION-PLAN.md#p0-02) | 真实 Chromium MV3 扩展（`options.html`） | 更换不同身份 Token 时 `ConnectionChangeDialog` 阻断无确认清队列；隔离封存后新身份队列为 0，恢复原 Token 自动找回并落库 |
| [p0-04-android-web-conflict.png](./p0-04-android-web-conflict.png) | [P0-04](../review-5519c29b/REMEDIATION-PLAN.md#p0-04) | Android 15 模拟器 `g1scan`（新编 QA APK） | Android 离线修改同一大纲节点（`待同步队列: 2 条`）与 Web 并发修改重连后，服务端完整保留 Web 写入（零静默覆盖）且移动端显式上报 `同步冲突: 2` |
| [p1-10-tasks-p1-found.png](./p1-10-tasks-p1-found.png) | [P1-10](../review-5519c29b/REMEDIATION-PLAN.md#p1-10) | Chromium Web SPA（1440×900） | 207 条任务中唯一位于末页的 P1（`RD-207`）直达筛选 URL 首屏直接命中（`total=1`） |
| [p1-11-project-count-207.png](./p1-11-project-count-207.png) | [P1-11](../review-5519c29b/REMEDIATION-PLAN.md#p1-11) | Chromium Web SPA（1440×900） | 项目卡片 SQL 聚合总数显示 `0/207`，与数据库真实计数一致 |
| [p1-11-project-detail-count-207.png](./p1-11-project-detail-count-207.png) | [P1-11](../review-5519c29b/REMEDIATION-PLAN.md#p1-11) | Chromium Web SPA（1440×900） | 项目详情页顶栏权威计数与任务区已加载/总数严格对齐（`0/207`） |
| [p1-12-android-rd207-detail.png](./p1-12-android-rd207-detail.png) | [P1-12](../review-5519c29b/REMEDIATION-PLAN.md#p1-12) | Android 15 模拟器 `g1scan`（新编 QA APK） | 207 条任务场景下搜索 `RD-207` 并点击命中项直接打开 `task-detail-sheet`；`RD-200`/`RD-201` 深链同步验证通过 |
| [p1-13-drawer-320.png](./p1-13-drawer-320.png) | [P1-13](../review-5519c29b/REMEDIATION-PLAN.md#p1-13) | Chromium Web SPA（320×667） | 窄屏任务抽屉全宽、负责人与委派分行无包围盒重叠，备注区无截断叠字 |
| [p1-13-drawer-390.png](./p1-13-drawer-390.png) | [P1-13](../review-5519c29b/REMEDIATION-PLAN.md#p1-13) | Chromium Web SPA（390×844） | 390px 窄屏点击负责人中心仅打开负责人选择器，委派请求为 0 |
| [p1-14-conflict-375.png](./p1-14-conflict-375.png) | [P1-14](../review-5519c29b/REMEDIATION-PLAN.md#p1-14) | Chromium Web SPA（375×812） | 从同步菜单进入冲突弹窗时原 Popover 已关闭（单一活动层），展示可读文档标题与空间名而非原始 `doc_` ID |
| [p1-14-conflict-desktop.png](./p1-14-conflict-desktop.png) | [P1-14](../review-5519c29b/REMEDIATION-PLAN.md#p1-14) | Chromium Web SPA（1440×900） | 桌面端冲突解决弹窗正文可读、无菜单遮挡、Esc 归还焦点 |
| [p1-15-orphan-preview.png](./p1-15-orphan-preview.png) | [P1-15](../review-5519c29b/REMEDIATION-PLAN.md#p1-15) | Chromium Web SPA（1440×900） | 存储设置孤儿预览仅列出已过期未认领孤儿（1 条），2 件已绑定附件与 1 件有效租约草稿均未误标 |
| [p2-23-clipper-queue-badge-1.png](./p2-23-clipper-queue-badge-1.png) | [P2-23](../review-5519c29b/REMEDIATION-PLAN.md#p2-23) | 真实 Chromium MV3 扩展（`popup.html`） | 单条离线剪藏后弹窗角标精确投影后台序号快照为 `1 条待同步`（不再错显 2 条） |
| [p2-24-android-outline-single-undo.png](./p2-24-android-outline-single-undo.png) | [P2-24](../review-5519c29b/REMEDIATION-PLAN.md#p2-24) | Android 15 模拟器 `g1scan`（新编 QA APK） | 原生编辑顶栏与 WebView 整棵无障碍树共仅 1 套撤销/重做按钮，连续输入后撤销/重做单步生效并落库 |

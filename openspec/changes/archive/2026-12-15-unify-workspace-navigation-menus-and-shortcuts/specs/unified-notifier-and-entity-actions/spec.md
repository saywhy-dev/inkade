# Spec Delta — unified-notifier-and-entity-actions

## Purpose

消除 Web 与编辑器间的通知通道旁路（14 处裸 `toastManager.add`），并用单一 `EntityActionSpec` 统一驱动实体右键菜单、行内更多菜单与危险项样式。

## ADDED Requirements

### Requirement: 3B-3 跨 Web 与 Editor 的唯一通知通道
通知能力 SHALL 下沉至 `apps/web` 与 `packages/editor` 共同依赖的共享层，补齐 `info()` 方法、统一 `withAction` / `withUndo` 点击后自动关闭行为与错误 `title + description` 展示规范，并清零业务与编辑器中全部裸 `toastManager.add` 调用及本地 `FALLBACK_NOTIFIER`。

#### Scenario: 编辑器与工作区各模块触发成功、提示、错误与撤销通知
- **WHEN** `packages/editor` 链接/沙箱动作或 `apps/web` 设置/同步/任务模块触发任意通知
- **THEN** 所有通知均经过共享 notifier，拥有一致的超时时长、错误详情层级与 Undo 按钮关闭行为，全仓无业务直接调用 `toastManager.add`

### Requirement: 3B-4 单一 EntityActionSpec 驱动右键与行内菜单
文档、任务、空间、收件箱、线程、项目、图谱节点与回收站条目 SHALL 通过共享 `EntityActionSpec` 生成右键 `EntityContextMenu` 与行内 `···` 菜单（含补齐项目/图谱/回收站右键与收件箱行内 `···`），删除重复的菜单 renderer 复制；所有危险项 SHALL 统一采用 `variant="destructive"` 置底分组，菜单显示的快捷键提示 SHALL 从快捷键注册表反查生成，严禁展示未实现的幽灵快捷键。

#### Scenario: 对比同一实体的右键菜单与顶部/行内更多菜单
- **WHEN** 用户分别右键点击或点击 `···` 打开同一文档、任务、空间或收件箱条目的操作菜单
- **THEN** 菜单分组顺序、可用项、禁用态、危险项红色样式与真实可用的快捷键提示保持一致

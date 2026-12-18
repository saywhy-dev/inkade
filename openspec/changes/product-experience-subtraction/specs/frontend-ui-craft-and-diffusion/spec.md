# frontend-ui-craft-and-diffusion Delta Specification

## MODIFIED Requirements

### Requirement: UI-3 紧凑顶部防裁切、Agenda 独立滚动、侧栏底栏布局与浮层/热区精修
文档 Hero 在空态隐藏/有值直显与 `compactTop` 模式下 MUST 不被顶部滚动容器裁切，且属性网格在 `pending schema` 加载态不得被误判为空态、新增或已有属性直接展开；`AgendaPlanningSidebar` 包裹容器 MUST 使用 `flex flex-col` 使 `AgendaBacklogSection` 任务列表支持独立纵向滚动；`WorkspaceSidebar` 底栏 `[设置 / 回收站 / 快捷键]` 按钮组 SHALL 靠左对齐并提升尺寸至 `icon-sm`；高频工具栏与浮层 MUST 防视口裁切并具备舒适点击热区。

#### Scenario: 查看侧栏左下角底栏与 Agenda 待安排池
- **WHEN** 用户在桌面端查看左侧导航栏底栏与待办 Agenda 左侧栏
- **THEN** 底栏三个图标按钮清晰靠左排列且为 `icon-sm` 尺寸；Agenda 容量条间距得当且下方任务列表可独立滚动不推走日历区

#### Scenario: 空态隐藏/有值直显文档 Hero 兼容紧凑顶部防裁切与属性加载态
- **WHEN** 用户在 SidePeek 紧凑顶部或全页视图打开空白文档、已填属性文档、或等待空间属性 schema 加载
- **THEN** 标题行内身份触发器与元信息条不被顶部滚动容器裁切，schema 加载中不误闪空态，已有或新增属性直接展开（含只读 SidePeek），且保留既有 `doc-hero-attachments-pill` 与 `doc-props-overflow-toggle` 契约

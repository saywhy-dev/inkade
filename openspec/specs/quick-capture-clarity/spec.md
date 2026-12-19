# quick-capture-clarity Specification

## Purpose

让快记入口用清晰的结果动词表达最终生成物与落点，在切换模式时保护已输入的文本内容，并为全部四种模式提供统一回执与附件失败单点重试能力。

## Requirements

### Requirement: C1 结果导向的四种快记模式
快记入口 SHALL 采用「意图（记一笔 / 建待办）× 去向」二维模型：「记一笔」支持收件箱/指定空间/今日大纲（按路由智能预置：空间页留当前空间、每日页默认今日、全局默认收件箱）并外露去向、标签与附件/语音；「建待办」固定空间去向并默认外露空间、排期、优先级与附件/语音；次级属性折叠至「+ 更多属性」，切换意图或去向时无损保护已输入正文与附件。

#### Scenario: 提交前明确最终去向
- **WHEN** 用户从空间页、历史日期页或通用入口打开快记并选择「记一笔」或「建待办」（或在「记一笔」去向选择器中切换收件箱、空间或今日大纲）
- **THEN** 空间页保留当前空间作默认去向，每日页默认追加至今日大纲，全局入口默认落收件箱；「建待办」固定空间去向并直接外露排期与优先级，「记一笔」直接外露去向与标签，主按钮文案与实际写入动作一致

#### Scenario: 切换模式保护输入与附件
- **WHEN** 用户已输入正文并附加了文件，在快记内切换「记一笔」/「建待办」意图（例如从今日大纲切至待办）或切换到无法继承该附件的目标去向
- **THEN** 共用正文文本无损保留；对不可迁移的附件或字段（如 `captureAsTodo`、附件）先给出明确确认提示，用户取消切换时原输入与附件不丢失

### Requirement: C2 统一回执与附件失败单点重试
快记 SHALL 对全部四种模式返回包含实际目标对象、保存状态与直达操作的一致回执；当正文已持久化但部分附件上传失败时，重试动作 MUST 仅重传失败附件而不重复创建正文。

#### Scenario: 四种模式统一可直达
- **WHEN** 用户在线完成文档、待办、大纲追加或剪藏提交
- **THEN** 均展示可读目标名称与打开入口（不向用户暴露原始内部 ID 作为标题），点击即可打开刚生成的真实对象；连续创建仅在本次记录确认保存且无待解异常后清稿

#### Scenario: 附件部分失败单点重试
- **WHEN** 用户提交包含多个附件的快记记录，正文成功保存但其中一个附件上传失败
- **THEN** 回执持续呈现“正文已存、待重试失败附件”状态；用户触发重试后仅重新上传失败附件并绑定至已创建对象，重新读取结果正文仅一份且附件无重复

### Requirement: Zero-Decision New Document Entry with Dual-Engine Reachability
Creating a new document SHALL focus straight into a blank article without a redundant "blank article" button, showing 4 compact starter capsules (`大纲文档` first for 1-click dual-engine switching, plus template, unified clip/import, and voice) that auto-hide once body content is non-empty.

#### Scenario: Creating a new document allows immediate typing while keeping Outline one click away
- **WHEN** a user creates a new document and either starts typing immediately or clicks the starter strip before typing
- **THEN** cursor focus lands directly in the blank article with 4 compact starter pills (no redundant blank-article pill, `starter-outline-doc` immediately clickable, template lazy-query gating intact), and typing into the body automatically hides the starter strip

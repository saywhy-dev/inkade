# Spec Delta — saved-view-review-digest

## Purpose

把基于统一查询编译器的保存视图从被动列表升级为主动复盘工具，支持用户按保存视图筛选集一键生成受权限隔离的结构化复盘摘要并落盘到文档或今日大纲。

## ADDED Requirements

### Requirement: X6-1 基于 ObjectQueryAST 的保存视图复盘摘要生成
系统 SHALL 允许用户对任意保存视图触发复盘摘要生成，复盘结果 MUST 严格基于当前主体的 6-mouth SQL Scope Pushdown 与 `ObjectQueryAST` 查询结果构建，包含标准纯 Markdown 分组条目与原文档回链，并支持复制或防重写入目标文档/今日大纲。

#### Scenario: 对每周项目保存视图生成复盘摘录并写入文档
- **WHEN** 用户打开一个按标签与近 7 天更新时间筛选的保存视图并点击“生成复盘摘录”，选择写入当前周报文档
- **THEN** 系统仅纳入当前令牌有权限访问的匹配条目生成纯 Markdown 复盘摘录，经带 `expectedVersion` 的局部更新写入目标文档并保留修订快照，重复点击不会重复追加

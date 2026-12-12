# Inkade 5519c29b 修正改造计划

[原始报告](./Inkade-Review.md) · [发现清单](./findings.json) · [截图与证据](./MANIFEST.md) · [修复后对照图（独立目录）](../remediation-5519c29b/MANIFEST.md)

**状态：已完成实施与本机全栈终验（29/29 已勾选，分支 `fix/review-5519c29b-remediation`，基线 `main@8576008d`；未测平台/边界见文末单列）。** 6 项 P0、13 项 P1、10 项 P2 均按五批顺序交付，每项先写失败复现用例再做根因修复，未保留向后兼容 shim 或测试专用生产接口，并完成干净目录全量静态门禁、Lint、Typecheck、单测、覆盖率、变异测试、TLA+ 同步模型检验、全量 E2E、Desktop Sidecar/Rust/双库实测、Clipper MV3 实测与 Android 15 QA APK 实机复测。

## 开工与放行规则

- 立即止损：暂停无确认清队列、非原子另存、在途附件清理；恢复验证通过前将 ZIP 明示为内容导出。不得用放宽权限、禁用对账或吞错换取绿灯。
- 每项先按报告证据写失败用例，再改共享契约、存储与生产调用方，同批删除旧分支、更新中英文文案与必要文档。禁止测试专用生产接口。
- 每个复现使用隔离库和唯一标记；保存版本、操作顺序、请求结果、落盘及重启后读回证据。故障注入与正常流程分别记录。只有用户明确放弃或安全策略强制吊销可例外，须记录原因，不记录正文或密钥。
- 每项一个可独立复核的交付单元；勾选前附修复提交、失败前例、通过记录与回归图。若失败，停用危险操作并保全队列、快照和源库，不以回滚覆盖新写入。

## 第 1 批：数据守恒与恢复

**执行顺序**：01/02 先封住主动清理，03/04 再处理冲突；06 先确立附件归属，05 再用该归属构建导出。

**出批条件**：所有异常点均可在本地、修订或恢复库读回标记；不得只看 HTTP 成功。

### P0-01

- [x] **主动退出直接抹掉已入队的离线大纲**
- 改造位置：apps/web/src/components/workspace-sidebar/SidebarWorkspaceMenu.tsx:149-155 → apps/web/src/components/WorkspaceSidebar.tsx:296-300 → apps/web/src/lib/api.ts:365-371 → apps/web/src/lib/sync-runtime/session-registry.ts:26-76
- 实施：主动退出/换账户/换服务器共用一道前置检查：冻结新写入、落草稿、检查所有将被清理的队列/冲突/死信/附件；同步后复核、导出验证、明确放弃或取消。授权被吊销走独立安全清除路径，不把旧数据开放给新身份。回归必须从侧栏和设置真实点击，断网跨刷新核对标记。
- 回归与判定：侧栏、设置分别覆盖零待发、仅死信、仅附件、多标签页新增写入。取消或导出失败后重启仍有原文；同步成功再退出，新身份读不到旧稿。
- 交付与证据：提交 `3599c224`、`e5ae7b7e`、`c37b1cbd`；统一入口 `requestSessionExit` + `SessionExitGuardHost` + `SessionExitGuardDialog`（登记于 `scripts/wiring-manifest.json`）与独立强清路径 `performForcedSessionWipe`；单测 `apps/web/src/lib/sync-runtime/session-exit-guard.test.ts` + `apps/web/src/features/sync/sync-ui.test.tsx` 及 E2E `e2e/pre-release-offline-chaos.spec.ts` #6（连跑 3/3 稳定覆盖拦截→取消零丢数→显式勾选清空）；修复后对比图：[p0-01-session-exit-guard.png](../remediation-5519c29b/p0-01-session-exit-guard.png)。

### P0-02

- [x] **Clipper 只换 Token 就清空待同步剪藏**
- 改造位置：apps/clipper/src/shared/storage/scope.ts:39-43,88-99 → apps/clipper/src/shared/storage/settings.ts:396-418 → apps/clipper/src/ui/options/useOptionsController.ts:206-218
- 实施：改连接前由后台单写者做检查，阻止无确认清除；旧队列隔离封存或导出，只有验证为同一主体、工作区且权限允许才能显式迁移。重载扩展再验证，不得投递给错误身份。
- 回归与判定：用 Review777 覆盖同主体换密钥、换工作区、离线无法验明主体、写设置中断。恢复旧连接可找回，任何未授权新连接均不能查看或代发。
- 交付与证据：提交 `7b6b3aa3`、`9e374630`；后台单写者网关 `INKADE_CHANGE_CONNECTION` + 按作用域隔离槽 `CLIPPER_SCOPE_QUARANTINE_KEY` + 显式确认弹窗 `ConnectionChangeDialog`；单测 `apps/clipper/src/core/connection-gate.test.ts` + `offline-queue-single-writer.test.ts`（`offline-queue.ts` 变异击杀 7/7 = 100%）；真实 Chromium MV3 实测验证换 Token 阻断、取消保留、封存隔离（Token B 不可见）、切回 Token A 恢复并 flush 落库（HTTP 200）；修复后对比图：[p0-02-clipper-connection-guard.png](../remediation-5519c29b/p0-02-clipper-connection-guard.png)。

### P0-03

- [x] **冲突另存副本先销毁唯一草稿，再写副本**
- 改造位置：packages/sync-engine/src/core/engine-conflict-resolver.ts:180-225,280-326 → apps/web/src/features/sync/WorkspaceSyncOverlays.tsx:82-100
- 实施：用同一 outbox 事务读取最新草稿、写入有幂等 ID 的副本及依赖、移除冲突和后续记录；事务失败保留原稿，提交后可重放修复副本与搜索投影。逐个写点注入失败并强杀重开，至少保有一份可恢复稿。
- 回归与判定：在读冲突、写副本、重挂依赖、删原稿、提交后的投影重建处逐点中断。重启再点不得出现零份或多份副本；在 IDB 与 SQLite 两适配器复测。
- 交付与证据：提交 `47afe9ec`；`resolveConflictDuplicateAsNew` 改为单 outbox 原子事务（`packages/sync-engine/src/sqlite/tx.ts` 补齐 `SAVEPOINT/ROLLBACK TO` 嵌套事务），确定性幂等副本 ID + 提交后重启重放副本/搜索投影；IDB 与 SQLite 双适配器故障注入单测通过；TLA+ / TLC 同步协议检验 3,342 个状态、9 条不变量 + `NoDeadlock` 全成立。

### P0-04

- [x] **同一大纲节点跨端并发被静默覆盖**
- 改造位置：packages/sdk/src/react/sync/local-first-outline.ts:325-335 → apps/server/src/services/sync/sync-push-outline-ops.ts:214-220,262-282 → apps/server/src/services/sync/sync-push-outline.ts:82-120；apps/mobile/src/editor/useDocumentSaveLifecycle.ts:202-214
- 实施：节点或字段携带基线版本/哈希，在线 batch 与离线 push 共用事务内比较写入。不同节点和不相交字段合并；同字段分歧、删除后编辑保留双方、显式解决，不回 applied。回归覆盖 Web↔Web、Android↔Web 双顺序。
- 回归与判定：Web↔Web、Android↔Web 交叉交换提交顺序。不同节点或字段均保留；同字段、编辑遇删除须展示双方或可恢复修订。重复推送不增版本，不破坏 nodeId 和绑定。
- 交付与证据：提交 `c78fd521`、`d8a98098`；共享字段级基线比较（`packages/core/src/sync/outline-baseline.ts` + `apps/server/src/services/outline/baseline-conflict.ts`），REST `outline.batch`（409）与离线 `sync.push`（`conflict`）共用同一事务比较，Web/SDK/Mobile 自动携带基线；Android 15 模拟器 `g1scan` 实机验证离线编辑入队（`待同步队列: 2 条`）与 Web 同节点并发改写重连后，服务端完整保留 Web 写入（0 静默覆盖）且移动端显式上报 `同步冲突: 2`；修复后对比图：[p0-04-android-web-conflict.png](../remediation-5519c29b/p0-04-android-web-conflict.png)。

### P0-06

- [x] **清理孤儿能删掉另一页正在写作的附件**
- 改造位置：packages/db/src/repositories/sqlite/attachment.repo.ts:68-90 → apps/server/src/services/attachment-service.ts:922-946；apps/web/src/components/quick-capture/use-quick-capture-commit.ts:219-237；apps/web/src/components/quick-capture/attachment-binding.ts:134-145
- 实施：上传先创建带期限的草稿租约，提交时原子认领；清理只回收过期未认领项，事务内复核并标记，再异步删文件。绑定终态前保留本地原件，失败给重新上传入口。双页重放加并发认领测试。
- 回归与判定：双页交错执行上传→清理→提交、上传→提交→清理，外加租约超时、断网重传、重复清理。绑定成功必须可下载原字节，清理只删除确实无人认领者。
- 交付与证据：提交 `ece18fc1`、`d8a98098`、`a821fa3c`、`c2467e9b`；`attachments` 增加 `draft_lease_expires_at`/`claimed_at`/`deleted_at`（基线迁移同步），绑定/资产原子认领，两阶段事务墓碑后再删 blob（`attachment-orphan-gc.ts`），Web QuickCapture 绑定终态前保留本地原件并支持重传重绑；交错并发与租约超时单测 `apps/server/src/services/attachment-lease-and-orphan-gc.test.ts` 全绿。

### P0-05

- [x] **全库 ZIP 导出成功，两个已绑定附件均不在包内**
- 改造位置：apps/web/src/pages/settings/BackupExportTab.tsx:12-32 → apps/web/src/features/shell/export-workspace.ts:31-40 → apps/server/src/routes/v1/document-transfer.ts:126-143 → apps/server/src/services/export-service.ts:308-342
- 实施：按可见文档枚举实体绑定、正文引用和文档资产的并集，按 ID 去重并逐件授权；保存路径、绑定关系、字节和哈希。缺失必须标注部分成功，不能暴露无权文件。全新库恢复后比对附件哈希与归属。
- 回归与判定：覆盖只有绑定无链接、只有链接、重名、重复引用、文件缺失、不可访问。下载后在独立空库还原，逐件比对归属、长度与哈希；残包不得标完整，范围外资料不得入包。
- 交付与证据：提交 `665abfaa`、`2bad5f1f`；全库 ZIP 导出枚举 `entity_attachments` ∪ Markdown URL 引用 ∪ `document_assets` 并逐件授权，写入 `_inkade/attachments.json` 清单，返回 `X-Inkade-Export-Status: complete|partial`（暴露 CORS）与前端局部成功提示；单测 `apps/server/src/services/export-workspace-attachments.test.ts` 及独立空库导入还原实测均核对绑定归属、字节长度与 SHA-256 100% 一致。

## 第 2 批：授权、索引与跨端存储

**执行顺序**：07 先锁定可见集合；08 对账通过后再执行 17。09 依赖 05 的完整清单，15 复用 06，16 复用 01。

**出批条件**：不同身份查询结果严格隔离；迁移重试与首次成功结果一致；目录、清理和退出回执均可验证。

### P1-07

- [x] **Token 信任层限制在校验阶段被静默丢弃**
- 改造位置：docs/INTEGRATION-GUIDE.md:26-35；packages/core/src/types/scope.ts:20-28,103-115 → apps/server/src/routes/v1/admin.ts:59-63；apps/server/src/services/scope-guard.ts:191-201
- 实施：立即严格拒绝未知授权键。统一 TokenScope、持久化、有效权限展示和 scope hash，按实体信任层在 REST、MCP、事件、同步、全文和向量查询一致执行；空集合拒绝。用真实受限身份做跨入口正反矩阵。
- 回归与判定：创建与更新均回读有效范围；对未知字段、空集合、单层及多层授权逐一验证。用相同主体比对 REST、MCP、事件、同步、全文、向量结果；收窄后旧游标和缓存不能沿用扩大范围。
- 交付与证据：提交 `d85d1404`、`9e374630`、`06f943cf`；`TokenScope` 创建/更新 schema `.strict()` 拒绝未知键（400）及空 `allowedTrustTiers: []`，`sync_entity_checksums` 新增 `trust_tier` 列，`computeScopeHash` 纳入 `allowedTrustTiers`（变异击杀 4/4 = 100%），六口（REST/MCP/SSE/Sync V2/FTS5/RAG `entity_chunks`）对称下推并更新 UI 与 `docs/INTEGRATION-GUIDE.md`；六口正反矩阵 `apps/server/src/security/p1-07-token-trust-scope.test.ts` 全绿，`scope-guard.ts` 变异击杀 17/20 = 85%。

### P1-08

- [x] **带标签文档写入与同步索引分裂，迁移部分写入后失败**
- 改造位置：packages/db/src/repositories/sqlite/document-repo-create.ts:242-253；packages/db/src/repositories/sqlite/document-helpers.ts:278-291；packages/db/src/repositories/sqlite/entity-tag.repo.ts:199-224；packages/db/src/repositories/sqlite/sync.repo.ts:346-354；apps/desktop/src/migration/reconcile.ts:240-262
- 实施：统一标签写入入口，同一事务为每个增删改写变更及 checksum；命中已有行时核验索引；按工作区做差集修复。保留严格对账和可持久恢复的检查点，失败显示已写范围。测试首次回填后创建、迁移、失败续跑和无重复。
- 回归与判定：先跑首次回填，再建带标签文档、改名、解绑、删除，比较关系表、变更、checksum、拉取集合及目标库。中途回滚不得留下半条索引；重复修复差集应为空。
- 交付与证据：提交 `4bbfd0d4`、`54be8824`、`76874b87`；统一事务标签写入并同步发出 `sync_changelog` + `sync_entity_checksums`、幂等工作区 checksum 差集修复与持久化迁移检查点（`MigrationCheckpointStore` + `writtenRanges`）；并在独立双库实测中额外捕获并根治了迁移时派生 `wikilink` 重复落行问题（`entity-link.repo.ts` 1:1 替换未入日志派生行 + `reconcile.ts` 对目标多余 `entity_link` fail-closed）；单测 `p1-08-migration-checkpoint.test.ts` + 独立双库实测源/目标 `entity_links` 2→2 精确对齐。

### P1-17

- [x] **新启动的默认目标无法走默认空库迁移**
- 改造位置：apps/server/src/app.ts:364-367；packages/db/src/seed.ts:124-155；apps/web/src/features/desktop/LocalToRemoteMigrationWizard.tsx:134-154；apps/desktop/src/migration/migrate.ts:68-86
- 实施：提供明确的未播种迁移目标，或持久化种子身份和原始指纹；仅对未被编辑的种子提供显式处理，预检后选策略。严禁按标题删用户文档。
- 回归与判定：分别测试未播种目标、自动播种目标、已改写种子、同标题用户文档。阻断时目标零写入；合法迁移中断后续跑不得重复创建，完成后按 08 对账。
- 交付与证据：提交 `68d7ef1d`、`76874b87`；支持 `INKADE_SKIP_SEED=true` / `seedMode: "structure_only"` 明确空目标、不可伪造 `document_seed_identities` 指纹表、`GET /api/v1/migration/target-preflight` 与 `POST /api/v1/migration/pristine-seeds/purge` 事务复核及向导策略 UI；单测 `apps/desktop/src/migration/p1-17-unseeded-target.test.ts`（含 7 项全场景 + wikilink 零重复验证）与 `migration-target-service.test.ts` 全绿。

### P1-09

- [x] **目录镜像实际是增量下载，计划任务只属于设置面板**
- 改造位置：apps/web/src/pages/settings/SyncAndMirrorSettings.tsx:39-59 → apps/web/src/pages/settings/backup/desktop-mirror-adapter.ts:112-149,157-188；apps/web/src/features/desktop/MarkdownMirrorPanel.tsx:92-102；apps/desktop/src/markdown-mirror.ts:350-374
- 实施：Web 无持久目录权限时明确只提供完整导出，或提供基线及可验证增量链。桌面使用授权真实目录，调度归应用服务；写盘回读后推进清单。验收关闭设置、重启、删除、改名、拒绝写盘和恢复。
- 回归与判定：以第二次仅变更一篇为例，验证新增、修改、删文、外部修改、目录失权和磁盘满。离开设置面板仍按约定执行；写失败不前移清单，不误删非托管文件。
- 交付与证据：提交 `81ee0ed3`；桌面端实现真实目录写盘 + SHA-256 回读校验 + 恢复日志 + 非托管/外部修改保护（`apps/desktop/src/markdown-mirror.ts`、`mirror-tauri-fs.ts`、Rust `apps/desktop/src-tauri/src/mirror_fs.rs`），应用级单色调度器挂入 `AppShell`，Web 端诚实区分完整快照/可验证增量链导出；单测 `markdown-mirror.test.ts`、`mirror-tauri-fs.test.ts`、Rust `cargo test` 18/18 与真实磁盘目录实测（修改/删除/保护 `my-handwritten-note.md`/写失败不推进清单）全绿。

### P1-15

- [x] **已绑定的附件被全部标成孤儿**
- 改造位置：apps/web/src/pages/settings/StorageSettings.tsx:25-51；packages/sdk/src/resources/admin.ts:203；packages/core/src/types/route-queries.ts:150-153；apps/server/src/services/attachment-service.ts:740-765；packages/db/src/repositories/sqlite/attachment.repo.ts:119-123
- 实施：列表、估算和删除共用同一个带权限及租约的候选查询。提交清理前复核，结果展示实际数量。用已绑定、仅正文引用、在途、已过期四类样本验收。
- 回归与判定：构造两件绑定、一个过期孤儿、一个有效租约。列表、数量、字节和确认范围一致；预览后若被认领，执行时跳过并反馈，刷新后与真实剩余集合一致。
- 交付与证据：提交 `7fdff9e8`、`69ace811`；统一 `findAuthorizedOrphanCandidates` 驱动预览/估算/清理，清理按预览 ID 集合执行并返回 `skippedCount`/`skippedIds`；单测 `apps/server/src/routes/v1/attachment-orphans-p1-15.test.ts` 与实机 Web 存储页预览验证全绿；修复后对比图：[p1-15-orphan-preview.png](../remediation-5519c29b/p1-15-orphan-preview.png)。

### P1-16

- [x] **移动端退出的撤销请求不等于令牌已失效**
- 改造位置：apps/mobile/src/api/mobile-sync-runtime.ts:313-344；apps/server/src/services/token-service.ts:207-215；packages/core/src/scope.ts:430-438；apps/mobile/src/__tests__/mobile-security-workspace.test.ts:137-181
- 实施：明确区分断开设备与撤销凭据。个人访问令牌提示需 owner 撤销；如需远端登出，提供只作用于当前设备的会话机制，不开放管理权。验证退出后旧设备凭据的实际状态。
- 回归与判定：普通令牌自撤销 403、离线超时、有效设备撤销分别测。查本地凭据，再以原凭据请求 whoami 判定远端结果；本地断开不能显示为服务端已撤销。
- 交付与证据：提交 `805abc88`、`f0549d6d`；维持管理员 `tokens.revoke` 对普通令牌 fail-closed 403，新增仅作用于当前非 owner 治理凭据的 `POST /api/v1/tokens/self/revoke`（登记入 MCP coverage），移动端返回诚实 `SignOutOutcome` 区分 `revoked` / `local_only_requires_owner_revoke` / `local_only_offline_or_timeout` / `local_only_failed`；单测 `apps/server/src/security/p1-16-mobile-signout-token-contract.test.ts` 与 `mobile-security-workspace.test.ts` 全绿。

## 第 3 批：查询、导航与保存反馈

**执行顺序**：10 定义筛选和游标语义，11/12 对齐统计和导航；20–22 共用写入回执，23 使用 02 的队列快照。

**出批条件**：冷启动、热缓存、离线恢复三种路径对同一数据给出一致结果，未知状态不显示为成功或空。

### P1-10

- [x] **任务中心会把未加载的唯一 P1 报成不存在**
- 改造位置：apps/web/src/features/tasks/hooks/useTasksListModel.ts:69-97,184-197 → apps/web/src/features/tasks/components/TasksWorkspaceContent.tsx:226-265
- 实施：服务端和本地副本使用同一查询规范，先过滤再分页、计数；未完整扫描不得给确定空态。回归首屏无匹配、末页唯一命中、刷新和复制 URL 一致。
- 回归与判定：构造 207 条、唯一 P1 在末页。直达筛选 URL、逐页加载再筛、切项目、清筛选、返回重进，均命中同一 ID；快速切筛选时迟到结果不得覆盖新条件。
- 交付与证据：提交 `ec575015`、`974e3558`、`f0549d6d`、`a54aafc0`；统一 `TaskQuerySpec` 下推全部过滤规则到 SQL 先滤后分页计数（并补齐 `LIKE ... ESCAPE '\\'` 保护 `snake_case` 与 `%` 字面量搜索），加部分扫描空态护栏与过期响应防护；单测 `apps/server/src/routes/v1/tasks-p1-10.test.ts`（含 207 条末页 P1 与 `_`/`%` 转义用例）、`e2e/unified-ux-overhaul.spec.ts` 与实机 Web 207 条验证全绿；修复后对比图：[p1-10-tasks-p1-found.png](../remediation-5519c29b/p1-10-tasks-p1-found.png)。

### P1-11

- [x] **项目统计把样本长度当总数**
- 改造位置：apps/web/src/features/projects/ProjectsView.tsx:81-103,182-196；apps/web/src/features/projects/ProjectTasksSection.tsx:86-98,127-139,152-164
- 实施：按权限在库内聚合项目总数、完成数；详情用可继续的分页和明确已加载量。多个项目交错、已完成在末页时，卡片与详情总数须一致。
- 回归与判定：用多个项目覆盖 0、99、100、101、199、200、207 条与受限可见范围。与数据库分组计数比较，完成、移动、删除后卡片与详情同步更新，末页可达。
- 交付与证据：提交 `bf5d69dd`、`3e960aae`、`a54aafc0`、`a821fa3c`；SQL `GROUP BY project_id` 作用域感知 `listProjectTaskStats` + `useInfiniteInkadeTasks` 分页至末页 + 乐观/水合缓存完整保留 `taskStats`；单测 `projects-task-stats.test.ts`、`project-task-stats-service.test.ts`、`local-first-entities.test.tsx`、E2E `enterprise-kernel.spec.ts` 与实机 Web 207 条项目验证全绿；修复后对比图：[p1-11-project-count-207.png](../remediation-5519c29b/p1-11-project-count-207.png) · [p1-11-project-detail-count-207.png](../remediation-5519c29b/p1-11-project-detail-count-207.png)。

### P1-12

- [x] **Android 搜索命中却打不开第 201 条之后的任务**
- 改造位置：apps/mobile/src/features/search/search-helpers.ts:52-53 → apps/mobile/src/features/tasks/useInfiniteMobileTasks.ts:13,37-62 → apps/mobile/src/features/tasks/NativeTasksListParts.tsx:174-176,237-249
- 实施：按 ID 独立取详情，离线查副本，显示加载、无权限、不存在及未缓存状态；列表滚动与详情解耦。冷启动直接深链末页 ID 验收。
- 回归与判定：在 Android 冷启动和返回列表两种场景，依次打开 RD-200、RD-201、RD-207。验证正确 ID、返回位置、离线已缓存与未缓存、删除和撤权，不靠预取全部页。
- 交付与证据：提交 `e3eff363`；独立 `useMobileTaskDetail(taskId)` + 离线副本回退 + 显式加载/离线未缓存/403/404/已删态面板 `TaskDetailStateSheet.tsx`；单测 `apps/mobile/src/features/tasks/mobile-task-detail.test.tsx` 及 Android 15 模拟器 `g1scan` 实机 207 条任务搜索直达 `RD-207` + `RD-200`/`RD-201` 深链验证全绿；修复后对比图：[p1-12-android-rd207-detail.png](../remediation-5519c29b/p1-12-android-rd207-detail.png)。

### P2-20

- [x] **已自动保存、冲突和服务端正文同时出现**
- 改造位置：apps/web/src/features/docs/useDocumentSaveAndOutlineMutations.ts:107-115,129-140；apps/web/src/features/docs/DocumentHeaderTitle.tsx:10-22,64-67；packages/sdk/src/react/sync/local-first-documents.ts:232-246
- 实施：按文档和 mutationId 统一状态：仅本机、待同步、已同步、冲突、部分失败。冲突优先，保留本地稿入口，不用全局数字替代当前文档状态。
- 回归与判定：延迟旧成功回执，再制造新编辑或冲突；标题栏、正文与同步面板按同一文档版本显示。刷新后能找到本地稿，解决并确认远端后才显示已同步。
- 交付与证据：提交 `8659e9d4`；按文档推导状态 `deriveDocumentSyncStatus`（`conflict > partial_failed > local_only > pending_sync > synced`）与单调 `(mutationId, sequence)` 回执追踪，冲突态优先并提供直达解决入口；单测覆盖迟到旧回执与冲突优先级全绿。

### P2-21

- [x] **快记提示存入收件箱，实际进入 Research**
- 改造位置：apps/web/src/components/quick-capture/use-quick-capture-commit.ts:215-237
- 实施：回执从实际空间、模式及附件提交状态生成，提供打开目标；部分成功不清理失败项。按模式核对提示和数据库。
- 回归与判定：分别落在 Research、收件箱及离线队列；点击提示应定位同一文档，核对 spaceId。附件绑定失败显示部分成功与单独重试，不重复创建正文。
- 交付与证据：提交 `44e3483a`；`buildQuickCaptureReceipt` 严格根据实际落库空间、离线入队态与附件局部失败态生成回执及直达动作，附件失败保留待重试项不重复建文；单测与 QuickCapture 回归全绿。

### P2-22

- [x] **刚创建文档即并发发送尚不成立的远端请求**
- 改造位置：apps/web/src/components/quick-capture/use-quick-capture-commit.ts:232-237；apps/web/src/features/docs/useDocumentSecondaryQueries.ts:87,166-175；apps/web/src/features/docs/EmbeddedDocumentBacklinks.tsx:99-103
- 实施：标记待创建实体，本地展示用副本；只在创建确认后触发依赖查询，折叠面板按需加载。不要全局吞 404。
- 回归与判定：延迟创建确认，记录七类依赖请求的时间线；确认前远端请求数为零，确认后正常加载。撤销、失败、切文档时旧请求不回填，真 404 仍可见。
- 交付与证据：提交 `3d08f95f`；`pending-create.ts` 注册表拦截 7 类远端二级文档查询直至 `document.create` 落定（建文期间 0 个 404，真 404 保持暴露），折叠反链按需展开加载；延迟建文时间线单测与 E2E 全绿。

### P2-23

- [x] **Clipper 队列显示 2 条，实际只有 1 条**
- 改造位置：apps/clipper/src/ui/popup/usePopupClipActions.ts:160-178；apps/clipper/src/ui/shared/useSettingsSync.ts:66-70；apps/clipper/src/ui/stores/settings-store.ts:32-58
- 实施：由后台返回带序号的队列快照，页面只投影，不手加；对回包早于或晚于存储事件都校验徽标。
- 回归与判定：颠倒存储通知与入队回调顺序，连续打开弹窗、失败重试、恢复发送与切换连接。每次稳定后徽标等于当前范围内实际队列长度，单条不能显示两条。
- 交付与证据：提交 `477c5352`；后台单写者下发单调 HLC `revision` 快照，移除全部 UI 手工 `count + 1` 与乱序低版本覆盖；单测 `apps/clipper/src/ui/popup/queue-badge-projection.test.ts` 与真实 Chromium MV3 实测验证单条入队角标精确为 `1 条待同步`；修复后对比图：[p2-23-clipper-queue-badge-1.png](../remediation-5519c29b/p2-23-clipper-queue-badge-1.png)。

## 第 4 批：窄屏与原生交互

**执行顺序**：以 10/12 的真实任务、03/20 的真实冲突复测；24 必须用重新同步资产的 APK。

**出批条件**：各控件实际命中正确，焦点可返回，键盘及安全区不遮挡操作，每个动作只执行一次。

### P1-13

- [x] **窄屏任务抽屉点负责人，实际命中委派给 Agent**
- 改造位置：apps/web/src/features/tasks/TaskDetailDrawer.tsx:219-245；apps/web/src/features/tasks/components/TaskDualTrackSection.tsx:130-148；apps/web/src/features/tasks/components/TaskDetailPropertyStrip.tsx:307-326
- 实施：窄容器改全宽；负责人和委派分行，项目触发器限制可用宽度并截断，备注占位计入高度。320/360/390、长名称、大字体下对每个控件中心及边缘做真实命中断言。
- 回归与判定：320/360/375/390/768 宽度下用长标题、中英文字段和软键盘；测边界及元素中心后实际点击负责人。只开选择器、委派请求为零，备注与计数不叠字。
- 交付与证据：提交 `0dc6e57f`；窄屏全宽抽屉、负责人/委派分行、项目触发器宽度截断与 `shrink-0` 备注面板；新增真实浏览器命中断言 E2E `e2e/task-drawer-narrow-hit.spec.ts`（覆盖 320/360/375/390/768 × 中英文 + 22px 大字号，已随 128/128 全量 E2E 通过）；修复后对比图：[p1-13-drawer-320.png](../remediation-5519c29b/p1-13-drawer-320.png) · [p1-13-drawer-390.png](../remediation-5519c29b/p1-13-drawer-390.png)。

### P1-14

- [x] **冲突处理层被原同步菜单盖住，文档身份退化成 ID**
- 改造位置：apps/web/src/features/sync/SyncStatusPill.tsx:147-155,208-210 → apps/web/src/features/sync/WorkspaceSyncOverlays.tsx:30-36,169-179 → apps/web/src/features/sync/ConflictResolutionDrawer.tsx:276,364-369
- 实施：受控地先关 Popover 再开 Dialog，转移焦点；按 ID 取可读标题、空间与差异，技术 ID 放详情。断言弹窗打开时只有一层活动菜单且关键正文可见。
- 回归与判定：从同步菜单进入冲突，375 和桌面宽度均只留一个可交互层。Tab 不逃逸，Esc 只关闭当前层并归还焦点；重名文档可区分，内部键不作正文。
- 交付与证据：提交 `daee6d68`；受控 `SyncStatusPill` 打开冲突弹窗前先关闭 Popover（`suppressMenu`）并由 `finalFocus` 归还焦点，`conflict-document-identity.ts` 解析可读标题/空间/差异并将技术 ID 折叠；新增 E2E `e2e/conflict-overlay-ux.spec.ts`（375px + 1440px 单活动层/焦点陷阱/可读身份，已随 128/128 全量 E2E 通过）；修复后对比图：[p1-14-conflict-375.png](../remediation-5519c29b/p1-14-conflict-375.png) · [p1-14-conflict-desktop.png](../remediation-5519c29b/p1-14-conflict-desktop.png)。

### P2-24

- [x] **Android 大纲有两套撤销重做**
- 改造位置：apps/mobile/src/editor/DocumentEditChrome.tsx:140-159；apps/web/src/features/mobile-editor/MobileEditorCanvasPage.tsx:96-113,121-145；packages/editor/src/outline/ProseMirrorOutlineEditor.tsx:258-273；packages/editor/src/outline/outline-editor/OutlineToolbarHeader.tsx:88-111
- 实施：宿主定义唯一命令区，WebView 提供命令和可用状态，保留必要的结构导航。真机检查键盘展开、禁用状态和可见操作数量。
- 回归与判定：模拟器实测打开大纲、输入两次、撤销一次、重做一次、切后台及重载 WebView。每步只有一个入口、一次历史变更；文章模式与独立 Web 工具栏仍可用。
- 交付与证据：提交 `23b5eed4`；`ProseMirrorOutlineEditor` 增加 `hideHistoryActions`，原生宿主保持唯一撤销/重做入口并通过 Bridge `undo()/redo()/readHistoryState()` + `onHistoryStateChange` 同步；重新同步资产构建 QA Release APK（73 文件 SHA-256 校验通过）并在 Android 15 模拟器 `g1scan` 实机验证整棵无障碍树仅 1 套撤销/重做按钮，连续输入→撤销→重做落库成功；修复后对比图：[p2-24-android-outline-single-undo.png](../remediation-5519c29b/p2-24-android-outline-single-undo.png)。

## 第 5 批：工程防回归与发布复验

**执行顺序**：18/19 的校验前置到首个相关改动，25–29 随对应模块修复，本批集中从干净目录终验。

**出批条件**：反例确实失败、修复后全套稳定通过；不以单跑成功替代整套，不把未跑平台写成通过。

### P1-18

- [x] **生产接线检查对同名错导入、从未调用都给绿灯**
- 改造位置：scripts/check-production-wiring.ts:125-142,186-195,240-251；scripts/wiring-manifest.json:1-81
- 实施：用 TypeScript 符号解析追踪模块、别名和 re-export，区分类型与运行时。对关键入口加真实行为反例，拔掉保护后测试必须失败。不要把一般静态引用当作执行证明。
- 回归与判定：固定四组夹具：缺失、同名错模块、只导入未调用都必须失败，正常调用通过。再故意断开真实退出入口，行为用例必须失败，恢复接线后通过。
- 交付与证据：提交 `23230bce`、`e5ae7b7e`；`scripts/check-production-wiring.ts` 改用 TypeScript Compiler API 符号解析并区分类型导入与运行时调用；4 组正反夹具单测 `scripts/__tests__/check-production-wiring.test.ts` 与全仓 `bun run check:production-wiring` 全绿。

### P1-19

- [x] **移动编辑器 CI 在同步资产前就校验目标**
- 改造位置：.github/workflows/ci.yml:59；.github/workflows/mobile-ios-smoke.yml:79-82；apps/mobile/scripts/verify-mobile-editor-bundle.ts:39-49,65-68
- 实施：统一构建命令：build → sync:web-dist → 双目录 verify 与文件哈希 → 平台打包 → 反查包内文件。CI 从无缓存目录验收。
- 回归与判定：无缓存构建后同步再校验。分别删一件、改一字节、留一件旧文件均须失败。最后从 APK 解包比对相对路径集合和每件哈希，不能仅比总大小。
- 交付与证据：提交 `c2016730`；新增根命令 `prepare:mobile-editor`（`build:mobile-editor` → `sync:web-dist` → `verify:mobile-editor`），同步更新 `ci.yml`/`mobile-ios-smoke.yml`，新增 `--apk`/`--package` ZIP 反查模块 `apps/mobile/scripts/mobile-editor-package.ts`；实测删/改/残留夹具均失败，且本机无缓存重编前旧 APK 被 `--apk` 精确拦下，重编新 QA Release APK 后 73 文件 SHA-256（`cd7bc2b8e9155b51f6ffff79830aabad705bbdd8d25595a93f284031129ac64e`，7.04 MiB ≤ 8.50 MiB）全量反查通过。

### P2-25

- [x] **SpaceHub 用例不等数据到达就验项目名**
- 改造位置：apps/web/src/features/spaces/SpaceHubView.test.tsx:441-463；apps/web/src/features/spaces/SpaceHubView.tsx:257-269；apps/web/src/features/projects/ProjectsView.tsx:133-145,182,235
- 实施：区分加载态与空态，规范项目查询键；用可控延迟验证加载→项目行，等待业务元素而非 header，补齐缺失的测试查询返回。
- 回归与判定：控制项目响应晚于页头、返回空集合、失败再试。等待真实项目行，核对非空与空态互斥，重复执行单文件并回归全量，不加固定等待。
- 交付与证据：提交 `15d6febb`；`SpaceHubView`/`ProjectsView` 严格互斥 loading/error/empty/data 四态，统一 `apps/web/src/lib/projects-query.ts` 查询键；可控延迟 Promise 单测 10/10 零抖动通过。

### P2-26

- [x] **Quick-Add E2E 将任务键和标题当同一字段**
- 改造位置：e2e/productivity-workflows.spec.ts:130-133；apps/web/src/features/tasks/components/TaskCardTitle.tsx:22-39
- 实施：分开验证键和标题语义，固定是否属于项目，验收刷新后的任务、时间和分组。保留有键和无键两种场景。
- 回归与判定：在任务键可见和不可见两种布局中按新建任务定位，分开核对键与完整标题。另放同名旧任务作干扰项，错误标题必须令用例失败。
- 交付与证据：提交 `f421bc87`；`TaskCardTitle.tsx` 拆分 `task-card-key` 与 `task-card-title-text`，`e2e/productivity-workflows.spec.ts` 加入同名干扰项与有键/无键双场景校验，已随 128/128 全量 E2E 通过。

### P2-27

- [x] **Sidecar 冒烟测试仍要求旧迁移数量**
- 改造位置：scripts/build-sidecar.ts:376-380；packages/db/drizzle/meta/_journal.json:9-16
- 实施：以实际打包的迁移清单和哈希逐项校验，补建库、FTS、读写、关闭重开；删一条迁移作反例，不能只把 6 改 2。
- 回归与判定：从空目录构建二进制、建库、写读、验证全文检索、关闭重开再读取。移除一项迁移或篡改摘要应阻断；保留原有健康、权限与锁清理检查。
- 交付与证据：提交 `4c97b22f`；`scripts/lib/sidecar-migration-manifest.ts` 对打包磁盘与内联迁移逐项 SHA-256 校验（`0000_enterprise_kernel:90884dcc`、`0001_fts5:d6924871`），终验执行 `bun run scripts/build-sidecar.ts --smoke` 通过首启写库 + FTS CJK/marker 命中 + 正常关停 + WAL 校验 + 冷重启回读 + 锁清理全链。

### P2-28

- [x] **两套未接线的副本裁决函数已经与生产语义相反**
- 改造位置：packages/sync-engine/src/idb/replica-helpers.ts:43-59；packages/sync-engine/src/sqlite/replica-mappers.ts:129-142；packages/sync-engine/src/core/replica-consistency.ts:27-46
- 实施：删除两个旧出口，保留共享裁决；两个真实存储适配器跑同一组序号和版本契约。不要把 Knip 的全部候选当成死逻辑。
- 回归与判定：以 version=4、已有 syncSeq=28、入站 0 为固定回归，再遍历新旧版本、同序、删除与重放。对两个真实存储执行相同事件序列，比较最终值及序号。
- 交付与证据：提交 `3a8d27c1`；删除分叉旧函数 `shouldApplyIncomingEntry`（IDB）与 `isStaleIncomingEntity`（SQLite），保留 Dexie v2 schema，新增双真实适配器一致性测试 `packages/sync-engine/src/core/replica-store-parity.test.ts` 全绿。

### P2-29

- [x] **原生悬浮按钮测试保护的不是生产按钮**
- 改造位置：apps/mobile/src/components/native/native-primitives-polish.test.ts:704-716；apps/mobile/src/components/native/MobileFloatingFab.tsx:22-39；apps/mobile/app/(tabs)/_layout.tsx:80-89；apps/mobile/src/shell/FloatingCapsuleTabBar.tsx:154-193,294-295
- 实施：删除无消费者的旧实现和装饰性导出，测试真正的 tabs-capture-fab 点击、长按、键盘避让和暗色表现。
- 回归与判定：从真实 Tab 入口触发捕获，分别验证点击、长按、暗色、键盘和安全区；故意撤掉绑定时测试应红。仅删除已核实无消费者的符号，不按扫描结果批量删模块。
- 交付与证据：提交 `a7b0b585`；删除无消费者 `MobileFloatingFab.tsx` 与 4 个死 `FACADE` 常量（规范合并主实现），新增真实生产入口测试 `apps/mobile/app/__tests__/tabs-capture-fab.test.tsx` 通过。

## 统一终验与未测边界

### 已实测通过（均基于本分支最终代码 `fix/review-5519c29b-remediation`）

1. **全仓静态门禁**：`bun run check:static` — **19/19 PASS**（含 `check:licenses`、`check:i18n`、`check:health:strict`、`check:artifacts`、`check:production-wiring`、`check:ownership`、`check:persisted-shape`、`check:tag-sites`、`check:knip`、`check:deps`）。
2. **代码规范与类型检查**：`bun run lint` — **0 errors**；`bun run typecheck` — **4/4 PASS**（workspaces / scripts / e2e / server-verify）。
3. **全仓单测与独立性能集**：`bun run test` — **3,326 pass / 0 fail**（692/692 文件，含 8 项隔离性能测试，未与重构建并发）。
4. **覆盖率与变异测试**：`bun run check:coverage` — **22/22 桶 PASS**；`bun run test:mutation`（8 个本分支触及的核心安全/同步目标）— **8/8 PASS，250/277 击杀（90.25%）**。
5. **形式化同步协议模型检验**：TLA+ / TLC（`verify-sync-protocol`）— **3,342 个可达状态，9 条核心不变量 + `NoDeadlock` 全部成立**。
6. **全量 Playwright E2E（含 WCAG AA 对比度与 MV3 扩展）**：`bun run test:e2e` — **128/128 PASS**（3.6m，0 failed）。
7. **桌面端交付与实测**：`bun run scripts/build-sidecar.ts --smoke` **PASS**（2 份迁移 SHA-256 校验、FTS CJK+marker 命中、冷重启回读、锁清理、0 残留进程）；`cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` **18/18 PASS**（含 `mirror_fs`）；真实磁盘目录镜像与双 SQLite 库迁移对账实测（含 wikilink 2→2 精确对齐）**PASS**。
8. **Clipper 扩展交付与实测**：`bun run --filter @inkade/clipper build` + `verify-bundles.ts` **PASS**（`content-loader 2.9KB` / `content-page-ui 579.3KB` / `background 1113.4KB`）；真实 Chromium MV3 加载实测 `P0-02` 换连接守卫/封存/恢复 与 `P2-23` 队列徽标精确为 1 **PASS**。
9. **移动端交付与 Android 15 实机复测**：无缓存删除后 `bun run prepare:mobile-editor` **PASS**（73 文件 SHA-256 一致，7.04 MiB ≤ 8.50 MiB）→ 本机 QA Release APK 构建并经 `--apk` 逐文件 SHA-256 反查 **PASS**（且先实测旧 APK 反查失败作为负对照）→ Android 15 模拟器 `g1scan` 实机验证 **P1-12 / P2-24 / P0-04** 全通过，测试结束后已干净关闭模拟器与隔离服务端。
10. **修复后对照图**：14 张独立实机截图归档于 [docs/ui-baseline/remediation-5519c29b/MANIFEST.md](../remediation-5519c29b/MANIFEST.md)，未覆写 `docs/ui-baseline/review-5519c29b/` 内任何原始文件。

### 未测边界（诚实单列，不作已通过声明）

- **iOS 实机与 Xcode Release IPA 打包/签名**：本机仅验证 `mobile-ios-smoke.yml` 配置、移动编辑器资产哈希与跨平台单测，未在真实 iPhone 或 Xcode 归档 IPA 上做实机复测。
- **Android 物理真机与 Play Store 正式上传签名密钥**：本机使用 Android 15 arm64 模拟器（`g1scan`）与显式本地 QA 开关 `INKADE_ALLOW_DEBUG_RELEASE_SIGNING=true` 验证，未在物理手机或正式上传 keystore 上签名发布。
- **原生 Tauri GUI 长驻窗口定时镜像会话**：已通过 `build-sidecar.ts --smoke`、`cargo test` 18/18、真实磁盘目录镜像脚本及 React 集成单测，未长时间人工挂起 macOS/Windows 原生 Tauri 桌面 GUI 进程观察多轮墙钟定时触发。
- **真实 Firefox 浏览器 MV3/MV2 扩展运行时**：已校验 Firefox 构建包体与协议约束，真实扩展加载实测仅在 Chromium MV3 完成。
- **远端 GitHub Actions 云端流水线与多租户生产网络环境**：所有验证均在本地 macOS 隔离环境执行，未推送至远端触发云端 CI，未覆盖公网多租户部署与生产级 TLS/反向代理环境。

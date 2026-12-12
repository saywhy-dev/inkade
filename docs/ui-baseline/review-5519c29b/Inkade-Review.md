# Inkade 主分支只读审查｜5519c29b

**功能 5/10 · UI/UX 5.5/10 · 架构 6/10 · 工程健康 5/10。结论：不建议发布或托管唯一副本。** 这是面向发布风险的主观评分，不是按测试通过率换算。普通保存可用，但退出、争用、备份和失败恢复不可信。当前按要求停止扩查；以下 29 项均为截至停查已确认的行为、契约或工程问题，未改产品代码。

版本：main / 5519c29b13d7939080c417de9e3789a09e0c3f6c；原仓与隔离副本 Git tree 均为 f9c3a6ef21b9b43848468719e388bd51a8abbd4a，3463 个受控文件（非逐文件阅读声明）。单线程亲自检查，仓库外快照运行。P0 阻断数据托管；P1 高风险功能或发布条件；P2 体验、可维护性及测试可信度。源码路径相对仓库，日志与截图相对本报告，行号按原始文件。编号是本次索引。

## 修复顺序与放行条件

- **立即止损**：禁止无确认清队列；修好前关闭危险的另存路径及在途附件清理，不把现有 ZIP 或增量下载宣传为完整备份。不要放宽授权和对账来消除红灯。
- **第一批：数据守恒**。主动退出与强制吊销分离；原子替换冲突，节点并发比较，附件租约及导出恢复。用随机标记贯穿浏览器/Android、队列、服务端、修订和恢复库。每个失败点都能找到至少一份可恢复内容，或有用户明确放弃记录。
- **第二批：统一事实来源**。授权契约严格解析、标签与变更同事务、迁移可续、镜像验证写盘、任务先筛后分页并按 ID 导航。结果与刷新顺序和缓存冷热无关。
- **第三批：交互和工程门禁**。让界面区分本地/远端/失败；窄屏检查真实命中与遮挡；关键路径测试从用户入口开始，加入反例，修复 CI 顺序与断言后从空目录重跑。安全限制、备份和 P0 未验收前不放行。

## 确实成立的部分

- 正常 Web Daily 离线刷新保留 OFF-A 和 1 待同步，重连 push 200，随后 SQL 仍有文字。apps/web/src/features/daily/useDailyOutlineCrudMutations.ts:96-134；browser.log:105-123、conflict-sql.txt。普通文章按基线做合并，真实冲突返回双方而不是直接覆盖，见 apps/server/src/services/sync/sync-push-document-merge.ts:177-217、browser.log:525。大纲与副本恢复是另两条路径。
- 1024 篇样本加种子共 1026 篇，首次回填后限制不同响应大小，11/85/367 页均取回 2067 个不同实体。说明该样本分页可用，不代表持续新增的索引正确。scale.log:14,100,468。两库 quick_check 正常、外键检查无行，逻辑差异仍存在，见 db-audit.json。
- Pi 打包桥 initialize、tools/list 和 list_documents 实际返回数据（bridge.log）；Chromium MV3 配对、剪藏等进入真实 E2E（full-e2e.log:173-174）。QA APK 内 73 个 Web 文件与同步目录 SHA-256 全部一致（apk-audit.log）。桌面迁移拒绝错误对账是正确保护，不应删除。

## 逐项证据、代价、根治与验收

### P0 · 01 主动退出直接抹掉已入队的离线大纲

实测：同一浏览器会话断网输入 UNSENT42，待发送队列 1 条且含原文。点退出，无确认，仍离线时变 0；重连重新拉取后页面和 SQL 都没有。退出请求失败仍在 finally 清所有已知命名空间。packages/sync-engine/src/core/namespace.ts:76-94 和 apps/web/src/features/sync/SyncGuardBanners.tsx:297-326 已有保护器和三选弹窗，但未接退出；apps/web/src/features/sync/sync-ui.test.tsx:528-541 只手工挂了弹窗。

**源码**：apps/web/src/components/workspace-sidebar/SidebarWorkspaceMenu.tsx:149-155 → apps/web/src/components/WorkspaceSidebar.tsx:296-300 → apps/web/src/lib/api.ts:365-371 → apps/web/src/lib/sync-runtime/session-registry.ts:26-76

**证据**：browser.log:272-305,339；guard-refs.txt；afterSignout2.txt；db-audit.json；lost1.png、lost2.png、lost3.png

**根治与验收**：主动退出/换账户/换服务器共用一道前置检查：冻结新写入、落草稿、检查所有将被清理的队列/冲突/死信/附件；同步后复核、导出验证、明确放弃或取消。授权被吊销走独立安全清除路径，不把旧数据开放给新身份。回归必须从侧栏和设置真实点击，断网跨刷新核对标记。

### P0 · 02 Clipper 只换 Token 就清空待同步剪藏

实测 MV3：离线剪藏 Review777，存储中有 1 条 pending，换 Token 保存后为空，只有设置成功提示。连接范围按 URL 和 Token 摘要划分；先保存连接再清不同范围队列和草稿。未验证新旧 Token 是否同一人，不把隔离本身判错。

**源码**：apps/clipper/src/shared/storage/scope.ts:39-43,88-99 → apps/clipper/src/shared/storage/settings.ts:396-418 → apps/clipper/src/ui/options/useOptionsController.ts:206-218

**证据**：clip-run.log:24-41；clipqueue.png

**根治与验收**：改连接前由后台单写者做检查，阻止无确认清除；旧队列隔离封存或导出，只有验证为同一主体、工作区且权限允许才能显式迁移。重载扩展再验证，不得投递给错误身份。

### P0 · 03 冲突另存副本先销毁唯一草稿，再写副本

故障注入，非正常磁盘必现：真实文章冲突点另存，令 IndexedDB 的 document.create 写入抛 QuotaExceededError。顺序为先删旧记录再写新记录；报错后显示无冲突，刷新后浏览器持久存储无 A 稿，SQL 只剩 B。e2e/offline-sync-chaos.spec.ts:609-640 直接发副本 API，无法证明这一事务。

**源码**：packages/sync-engine/src/core/engine-conflict-resolver.ts:180-225,280-326 → apps/web/src/features/sync/WorkspaceSyncOverlays.tsx:82-100

**证据**：browser.log:624-651,677-691,730-731；article.log；db-audit.json；copyFailed.png、copyReload.png

**根治与验收**：用同一 outbox 事务读取最新草稿、写入有幂等 ID 的副本及依赖、移除冲突和后续记录；事务失败保留原稿，提交后可重放修复副本与搜索投影。逐个写点注入失败并强杀重开，至少保有一份可恢复稿。

### P0 · 04 同一大纲节点跨端并发被静默覆盖

实测两次：Web 离线 A 在 B 已提交后收到 applied v6，v5 的决议从当前正文消失。Android 15 离线 OFFLINE_M22 重连又覆盖 WebDecision93，v9→v10。历史版本仍在，并非物理不可恢复；用户却无冲突提示。稳定 nodeId 只定位对象，不检测同字段并发。

**源码**：packages/sdk/src/react/sync/local-first-outline.ts:325-335 → apps/server/src/services/sync/sync-push-outline-ops.ts:214-220,262-282 → apps/server/src/services/sync/sync-push-outline.ts:82-120；apps/mobile/src/editor/useDocumentSaveLifecycle.ts:202-214

**证据**：browser.log:125-128,341-344；conflict-sql.txt；mobile-conflict.log；webB.png、webAfterNative.png、nativeOfflinesm.png、nativeRecoversm.png

**根治与验收**：节点或字段携带基线版本/哈希，在线 batch 与离线 push 共用事务内比较写入。不同节点和不相交字段合并；同字段分歧、删除后编辑保留双方、显式解决，不回 applied。回归覆盖 Web↔Web、Android↔Web 双顺序。

### P0 · 05 全库 ZIP 导出成功，两个已绑定附件均不在包内

实测：会议纪要.txt、ORIGINAL-702.txt 均有有效文档绑定，正文未插入下载链接。实际 ZIP 只有 5 篇 Markdown 和 spaces.json。服务只从正文提取 URL，下载失败也直接跳过。用户若依赖此包恢复，将缺原件；源库仍在。

**源码**：apps/web/src/pages/settings/BackupExportTab.tsx:12-32 → apps/web/src/features/shell/export-workspace.ts:31-40 → apps/server/src/routes/v1/document-transfer.ts:126-143 → apps/server/src/services/export-service.ts:308-342

**证据**：receipt.log:1-6；browser.log:954-960；actual-download.zip；db-audit.json；receipt.png、zipSuccess.png

**根治与验收**：按可见文档枚举实体绑定、正文引用和文档资产的并集，按 ID 去重并逐件授权；保存路径、绑定关系、字节和哈希。缺失必须标注部分成功，不能暴露无权文件。全新库恢复后比对附件哈希与归属。

### P0 · 06 清理孤儿能删掉另一页正在写作的附件

实测双页：附件上传 201，尚未提交文档时清理删除 1 个、19 B；正文提交成功，绑定报 NOT_FOUND、retryable=false，刷新仍有死信。未绑定不是已废弃；清理先删文件，再删元数据，未在删除点复核。不能由此推断手机原文件也被删。

**源码**：packages/db/src/repositories/sqlite/attachment.repo.ts:68-90 → apps/server/src/services/attachment-service.ts:922-946；apps/web/src/components/quick-capture/use-quick-capture-commit.ts:219-237；apps/web/src/components/quick-capture/attachment-binding.ts:134-145

**证据**：browser.log:1117-1129,1143-1164；inflight.log；db-audit.json；inFlight.png、commitError.png、deadReload.png

**根治与验收**：上传先创建带期限的草稿租约，提交时原子认领；清理只回收过期未认领项，事务内复核并标记，再异步删文件。绑定终态前保留本地原件，失败给重新上传入口。双页重放加并发认领测试。

### P1 · 07 Token 信任层限制在校验阶段被静默丢弃

契约实测：向创建、更新 schema 传 allowedTrustTiers=[external_clip]，两者成功却都丢掉该字段。外部集成无法据此表达所承诺的限制。仅证实校验丢参，不推断已发生越权，不把 ContextPack 独立筛选当全局授权。

**源码**：docs/INTEGRATION-GUIDE.md:26-35；packages/core/src/types/scope.ts:20-28,103-115 → apps/server/src/routes/v1/admin.ts:59-63；apps/server/src/services/scope-guard.ts:191-201

**证据**：contract-proof.json；trust-check.json

**根治与验收**：立即严格拒绝未知授权键。统一 TokenScope、持久化、有效权限展示和 scope hash，按实体信任层在 REST、MCP、事件、同步、全文和向量查询一致执行；空集合拒绝。用真实受限身份做跨入口正反矩阵。

### P1 · 08 带标签文档写入与同步索引分裂，迁移部分写入后失败

双真实服务运行桌面迁移引擎：merge_existing 后目标已有 207 条任务；两条标签均 applied，但预期 2、验证 0。目标有 4 条标签关系、仅 2 条 checksum。独立实测首次回填后新增 triage-036，文档有标签，完整拉取的独立标签仍为 2。创建助手直接写标签，只记文档变更；再次 attach 命中已有行直接返回。不是标签物理丢失。

**源码**：packages/db/src/repositories/sqlite/document-repo-create.ts:242-253；packages/db/src/repositories/sqlite/document-helpers.ts:278-291；packages/db/src/repositories/sqlite/entity-tag.repo.ts:199-224；packages/db/src/repositories/sqlite/sync.repo.ts:346-354；apps/desktop/src/migration/reconcile.ts:240-262

**证据**：migration.log:16-59；tagcheck.log；db-audit.json

**根治与验收**：统一标签写入入口，同一事务为每个增删改写变更及 checksum；命中已有行时核验索引；按工作区做差集修复。保留严格对账和可持久恢复的检查点，失败显示已写范围。测试首次回填后创建、迁移、失败续跑和无重复。

### P1 · 09 目录镜像实际是增量下载，计划任务只属于设置面板

Web 实测两次执行只有一次下载；后续 ZIP 清单列 6 篇、实体仅 3 篇。适配器每次新建 Map，只还原 localStorage 清单，mkdir 空实现，unlink 只删 Map。调度随面板卸载停止是源码结论，未做后台长时计时或原生 Tauri UI 实测。增量本身合理，不能承诺本地目录及删除同步。

**源码**：apps/web/src/pages/settings/SyncAndMirrorSettings.tsx:39-59 → apps/web/src/pages/settings/backup/desktop-mirror-adapter.ts:112-149,157-188；apps/web/src/features/desktop/MarkdownMirrorPanel.tsx:92-102；apps/desktop/src/markdown-mirror.ts:350-374

**证据**：browser.log:94-99,733-735；actualMirror.png；md-run1.zip；db-audit.json；packages/i18n/src/locales/zh-CN/settings.ts:774、desktop.ts:60

**根治与验收**：Web 无持久目录权限时明确只提供完整导出，或提供基线及可验证增量链。桌面使用授权真实目录，调度归应用服务；写盘回读后推进清单。验收关闭设置、重启、删除、改名、拒绝写盘和恢复。

### P1 · 10 任务中心会把未加载的唯一 P1 报成不存在

实测 207 条，RD-207 是唯一 P1。直接筛选为 0 且无加载更多；先取全再筛，相同 URL 变为 1。远端只收到部分过滤条件，优先级/搜索在已取页执行，空态提前返回并移除分页。

**源码**：apps/web/src/features/tasks/hooks/useTasksListModel.ts:69-97,184-197 → apps/web/src/features/tasks/components/TasksWorkspaceContent.tsx:226-265

**证据**：project-data.log；browser.log:413-442,847-891,916-921；p1empty.png、p1present.png

**根治与验收**：服务端和本地副本使用同一查询规范，先过滤再分页、计数；未完整扫描不得给确定空态。回归首屏无匹配、末页唯一命中、刷新和复制 URL 一致。

### P1 · 11 项目统计把样本长度当总数

实测同一项目 SQL 207，卡片 0/200，详情 100。前者抓全局 200 后分组，后者只取当前项目 100。统计和进度不能用于决策。

**源码**：apps/web/src/features/projects/ProjectsView.tsx:81-103,182-196；apps/web/src/features/projects/ProjectTasksSection.tsx:86-98,127-139,152-164

**证据**：project-data.log；browser.log:141-145,170-174；projectCount.png、projectSmall.png

**根治与验收**：按权限在库内聚合项目总数、完成数；详情用可继续的分页和明确已加载量。多个项目交错、已完成在末页时，卡片与详情总数须一致。

### P1 · 12 Android 搜索命中却打不开第 201 条之后的任务

Android 15 对照：搜索 RD-207 后仍停列表，RD-200 正常出详情。路由传 ID，但只从已加载页找，找不到直接隐藏详情。边界由任务在结果集中的位置决定，不是编号本身。

**源码**：apps/mobile/src/features/search/search-helpers.ts:52-53 → apps/mobile/src/features/tasks/useInfiniteMobileTasks.ts:13,37-62 → apps/mobile/src/features/tasks/NativeTasksListParts.tsx:174-176,237-249

**证据**：nativeQuery2sm.png、native207latersm.png、native200sm.png；project-data.log

**根治与验收**：按 ID 独立取详情，离线查副本，显示加载、无权限、不存在及未缓存状态；列表滚动与详情解耦。冷启动直接深链末页 ID 验收。

### P1 · 13 窄屏任务抽屉点负责人，实际命中委派给 Agent

实测 390px 视口抽屉宽 293px，项目选择器右边界 414px。未指派横向 186.5–314.5，委派始于 249.5；前者中心命中后者。320px 备注占位与子任务计数也叠字。未执行实际委派。

**源码**：apps/web/src/features/tasks/TaskDetailDrawer.tsx:219-245；apps/web/src/features/tasks/components/TaskDualTrackSection.tsx:130-148；apps/web/src/features/tasks/components/TaskDetailPropertyStrip.tsx:307-326

**证据**：browser.log:379-392,926-939；dt390.png、p1drawer.png、wrap320.png

**根治与验收**：窄容器改全宽；负责人和委派分行，项目触发器限制可用宽度并截断，备注占位计入高度。320/360/390、长名称、大字体下对每个控件中心及边缘做真实命中断言。

### P1 · 14 冲突处理层被原同步菜单盖住，文档身份退化成 ID

375px 实测，从同步浮层点解决冲突，浮层仍挡在草稿和版本信息前。调用方未提供 documentTitles，宽屏也显示原始 doc_…；另存按钮暴露 duplicateOf。用户被要求决定覆盖哪一稿，却先要自己辨认文档和关闭遮挡。

**源码**：apps/web/src/features/sync/SyncStatusPill.tsx:147-155,208-210 → apps/web/src/features/sync/WorkspaceSyncOverlays.tsx:30-36,169-179 → apps/web/src/features/sync/ConflictResolutionDrawer.tsx:276,364-369

**证据**：browser.log:605-615；resolve375.png、resolveDesktop.png

**根治与验收**：受控地先关 Popover 再开 Dialog，转移焦点；按 ID 取可读标题、空间与差异，技术 ID 放详情。断言弹窗打开时只有一层活动菜单且关键正文可见。

### P1 · 15 已绑定的附件被全部标成孤儿

实测：请求带 orphanOnly=true，但服务层丢参，两个已绑定附件均被列为可永久删除，共 42 B。实际清理走另一个查询，删了 0 个。与上面真删在途附件是两个问题。

**源码**：apps/web/src/pages/settings/StorageSettings.tsx:25-51；packages/sdk/src/resources/admin.ts:203；packages/core/src/types/route-queries.ts:150-153；apps/server/src/services/attachment-service.ts:740-765；packages/db/src/repositories/sqlite/attachment.repo.ts:119-123

**证据**：browser.log:1035-1052,1100-1115；receipt.log；wrong-orphans.png、cleaned.png

**根治与验收**：列表、估算和删除共用同一个带权限及租约的候选查询。提交清理前复核，结果展示实际数量。用已绑定、仅正文引用、在途、已过期四类样本验收。

### P1 · 16 移动端退出的撤销请求不等于令牌已失效

真实服务契约测试，非 APK 点击：测试 Token 自撤销返回 403，随后 whoami 仍为 200，最后由 owner 清理。移动端尽力调用治理接口后清本地；测试的 mock 固定返回 200，断言仅证明发起顺序。拒绝普通 Token 做治理是正确的。

**源码**：apps/mobile/src/api/mobile-sync-runtime.ts:313-344；apps/server/src/services/token-service.ts:207-215；packages/core/src/scope.ts:430-438；apps/mobile/src/__tests__/mobile-security-workspace.test.ts:137-181

**证据**：mobile-policy.log

**根治与验收**：明确区分断开设备与撤销凭据。个人访问令牌提示需 owner 撤销；如需远端登出，提供只作用于当前设备的会话机制，不开放管理权。验证退出后旧设备凭据的实际状态。

### P1 · 17 新启动的默认目标无法走默认空库迁移

实测全新默认服务已有 Daily、Welcome 两篇 user 文档，blank_remote 返回 REMOTE_WORKSPACE_NOT_EMPTY，默认路径与初始化互斥。拒绝覆盖非空数据是对的。

**源码**：apps/server/src/app.ts:364-367；packages/db/src/seed.ts:124-155；apps/web/src/features/desktop/LocalToRemoteMigrationWizard.tsx:134-154；apps/desktop/src/migration/migrate.ts:68-86

**证据**：migration.log:1-16

**根治与验收**：提供明确的未播种迁移目标，或持久化种子身份和原始指纹；仅对未被编辑的种子提供显式处理，预检后选策略。严禁按标题删用户文档。

### P1 · 18 生产接线检查对同名错导入、从未调用都给绿灯

隔离最小夹具运行真实 auditProductionWiring：无导入被拦，导入另一模块的同名函数、只取函数真假值均通过。当前检查的是名字集合，不是预期实现到生产入口的关系，清单也未覆盖退出保护。

**源码**：scripts/check-production-wiring.ts:125-142,186-195,240-251；scripts/wiring-manifest.json:1-81

**证据**：wiring.json；guard-refs.txt；check:static-2.log:14

**根治与验收**：用 TypeScript 符号解析追踪模块、别名和 re-export，区分类型与运行时。对关键入口加真实行为反例，拔掉保护后测试必须失败。不要把一般静态引用当作执行证明。

### P1 · 19 移动编辑器 CI 在同步资产前就校验目标

本地干净目录重放：build 后直接 verify 默认检查两端，assets 缺失而失败；执行 sync:web-dist 后通过。7.02 MiB 超过建议值而非硬上限。未宣称远端 GitHub Actions 已运行。

**源码**：.github/workflows/ci.yml:59；.github/workflows/mobile-ios-smoke.yml:79-82；apps/mobile/scripts/verify-mobile-editor-bundle.ts:39-49,65-68

**证据**：verify-ci.log:16-19；verify-ci-after.log:29-31；apk-audit.log

**根治与验收**：统一构建命令：build → sync:web-dist → 双目录 verify 与文件哈希 → 平台打包 → 反查包内文件。CI 从无缓存目录验收。

### P2 · 20 已自动保存、冲突和服务端正文同时出现

实测文章冲突时标题旁绿色已自动保存，另一处 1 项冲突，正文为 B 版。入队成功和远端接受未区分。

**源码**：apps/web/src/features/docs/useDocumentSaveAndOutlineMutations.ts:107-115,129-140；apps/web/src/features/docs/DocumentHeaderTitle.tsx:10-22,64-67；packages/sdk/src/react/sync/local-first-documents.ts:232-246

**证据**：browser.log:523-548；articleConflict.png

**根治与验收**：按文档和 mutationId 统一状态：仅本机、待同步、已同步、冲突、部分失败。冲突优先，保留本地稿入口，不用全局数字替代当前文档状态。

### P2 · 21 快记提示存入收件箱，实际进入 Research

实测 Audit-701 已写入 spc_research，提示却为已保存到收件箱，该箱为 0。不同创建模式共用固定成功文案。

**源码**：apps/web/src/components/quick-capture/use-quick-capture-commit.ts:215-237

**证据**：browser.log:502-519；receipt.log:1-2；inbox701.png、commitError.png

**根治与验收**：回执从实际空间、模式及附件提交状态生成，提供打开目标；部分成功不清理失败项。按模式核对提示和数据库。

### P2 · 22 刚创建文档即并发发送尚不成立的远端请求

三次快记各观察到 7 个 404：相关、反链、未链接提及、PDF、线程、评论和历史，随后才 push 成功。本地产生 ID 不表示远端存在。未证明持久功能失败。

**源码**：apps/web/src/components/quick-capture/use-quick-capture-commit.ts:232-237；apps/web/src/features/docs/useDocumentSecondaryQueries.ts:87,166-175；apps/web/src/features/docs/EmbeddedDocumentBacklinks.tsx:99-103

**证据**：browser.log:444-452,943-951,1120-1128

**根治与验收**：标记待创建实体，本地展示用副本；只在创建确认后触发依赖查询，折叠面板按需加载。不要全局吞 404。

### P2 · 23 Clipper 队列显示 2 条，实际只有 1 条

同次剪藏截图显示 2 条待同步，存储仅 1 条。成功回调手加和存储变更重读并存，形成时序竞争；不是重复投递的证据。

**源码**：apps/clipper/src/ui/popup/usePopupClipActions.ts:160-178；apps/clipper/src/ui/shared/useSettingsSync.ts:66-70；apps/clipper/src/ui/stores/settings-store.ts:32-58

**证据**：clipqueue.png；clip-run.log:24-28

**根治与验收**：由后台返回带序号的队列快照，页面只投影，不手加；对回包早于或晚于存储事件都校验徽标。

### P2 · 24 Android 大纲有两套撤销重做

Android 15 截图可见原生头部与 WebView 大纲工具栏重复；文章已有隐藏顶栏参数。挤占编辑空间，非已证实的双历史栈错误。

**源码**：apps/mobile/src/editor/DocumentEditChrome.tsx:140-159；apps/web/src/features/mobile-editor/MobileEditorCanvasPage.tsx:96-113,121-145；packages/editor/src/outline/ProseMirrorOutlineEditor.tsx:258-273；packages/editor/src/outline/outline-editor/OutlineToolbarHeader.tsx:88-111

**证据**：nativeEditsm.png、nativeOfflinesm.png、nativeRecoversm.png

**根治与验收**：宿主定义唯一命令区，WebView 提供命令和可用状态，保留必要的结构导航。真机检查键盘展开、禁用状态和可见操作数量。

### P2 · 25 SpaceHub 用例不等数据到达就验项目名

完整单测两轮均 3047 过、1 败。单文件重复共 24 个测试执行，3 败均为此断言。只等待 header，组件查询尚无数据也可渲染空态。不是项目持久丢失证据。

**源码**：apps/web/src/features/spaces/SpaceHubView.test.tsx:441-463；apps/web/src/features/spaces/SpaceHubView.tsx:257-269；apps/web/src/features/projects/ProjectsView.tsx:133-145,182,235

**证据**：unit.log:2,1359；test-2.log:2,1359；isolated-space.log:970,1415,1860,1902-1905

**根治与验收**：区分加载态与空态，规范项目查询键；用可控延迟验证加载→项目行，等待业务元素而非 header，补齐缺失的测试查询返回。

### P2 · 26 Quick-Add E2E 将任务键和标题当同一字段

整套 125 过、1 败；期望纯标题，实际前缀 TSK-9，单跑通过。断言整个 p，不能据此认定任务创建失败。

**源码**：e2e/productivity-workflows.spec.ts:130-133；apps/web/src/features/tasks/components/TaskCardTitle.tsx:22-39

**证据**：full-e2e.log:105-126,175-177；isolated-pw.log；quickadd-failure.png

**根治与验收**：分开验证键和标题语义，固定是否属于项目，验收刷新后的任务、时间和分组。保留有键和无键两种场景。

### P2 · 27 Sidecar 冒烟测试仍要求旧迁移数量

二进制编译并发出 ready，随后断言至少 6 条，实际 2 条与当前基线一致。预编译 sidecar 后 Rust 16/16 通过，不代表完整桌面应用已验收。

**源码**：scripts/build-sidecar.ts:376-380；packages/db/drizzle/meta/_journal.json:9-16

**证据**：sidecar.log:1-13；rust2.log:25

**根治与验收**：以实际打包的迁移清单和哈希逐项校验，补建库、FTS、读写、关闭重开；删一条迁移作反例，不能只把 6 改 2。

### P2 · 28 两套未接线的副本裁决函数已经与生产语义相反

函数对照：同版本、已有序号 28、传入本地乐观序号 0，共享实现接收，两个旧助手拒绝。生产 IDB 和 SQLite 都使用共享实现，当前不是线上双端分叉。

**源码**：packages/sync-engine/src/idb/replica-helpers.ts:43-59；packages/sync-engine/src/sqlite/replica-mappers.ts:129-142；packages/sync-engine/src/core/replica-consistency.ts:27-46

**证据**：monotonic.json；knip-proof.json；packages/sync-engine/src/idb/replica-db.ts:128、sqlite/replica-store.ts:151

**根治与验收**：删除两个旧出口，保留共享裁决；两个真实存储适配器跑同一组序号和版本契约。不要把 Knip 的全部候选当成死逻辑。

### P2 · 29 原生悬浮按钮测试保护的不是生产按钮

静态链：测试仅验证旧阴影函数，导航实际用 FloatingDockCaptureButton。旧组件入口只转出类型。另发现四个只见定义的 FACADE 常量，不表示它们旁边的业务实现都未用。

**源码**：apps/mobile/src/components/native/native-primitives-polish.test.ts:704-716；apps/mobile/src/components/native/MobileFloatingFab.tsx:22-39；apps/mobile/app/(tabs)/_layout.tsx:80-89；apps/mobile/src/shell/FloatingCapsuleTabBar.tsx:154-193,294-295

**证据**：knip-proof.json；apps/mobile/src/components/native/index.ts:48-50；apps/desktop/src/migration-engine.ts:7；apps/server/src/application/dispatcher.ts:6；apps/server/src/services/sync/sync-pull-service.ts:6；apps/clipper/src/core/offline-queue.ts:7

**根治与验收**：删除无消费者的旧实现和装饰性导出，测试真正的 tabs-capture-fab 点击、长按、键盘避让和暗色表现。

## 验证边界

- 通过：静态 19 项、lint、typecheck、Web 与移动编辑器构建、补同步后的 verify、插件构建、Clipper Chrome/Firefox 构建校验、千文档专项 5/5、Web 预算、产物检查、Android 生成配置检查、QA APK 构建安装和 Android 15 arm64 模拟器操作、预编译后 Rust 16/16。完整单测、完整 E2E、sidecar smoke、干净目录移动校验的红灯均保留，见上述明细。gates.txt 为历次尝试，含修正快照环境前的记录，不可直接累加。未用单跑通过冲销整套失败。
- 视觉：先看 docs/ui-baseline/INDEX.md 与基线拼图 base.jpg，再用真实 Chromium 多宽度、明暗主题、故障态和 Android 模拟器观察。部分重点截图见 narrow-final.jpg、review-doc.jpg、native-last.jpg。无独立评审人。浏览器使用本地自动登录的隔离 owner；受限 Token 测试另列。迁移实测是生产引擎连接两个临时服务，不是 Tauri 原生点击。
- 未核验：iOS 真机、Android 物理机/正式签名和商店分发、原生 Tauri 全流程及真实目录后台定时、Firefox 真浏览器、全部 ADE 宿主、全权限组合与多租户部署、真实云端 CI、完整变异/覆盖率、长时间高并发、所有导入格式及灾备还原。移动端退出清理源码见 apps/mobile/src/api/mobile-sync-runtime.ts:177-189,337-344，未据此声称已在 APK 复现 Web 退出丢稿。未宣称完成逐行审计或已修复。

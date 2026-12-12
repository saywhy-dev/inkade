# 5519c29b 审查截图清单

[完整报告](./Inkade-Review.md) · [29 项问题](./findings.json) · [分批整改](./REMEDIATION-PLAN.md) · [返回图鉴](../INDEX.md)

97 张现场图，保留原名。编号标注对应复现或对照场景，不是修复后的视觉标准；无直接编号的为背景参考。Android 的 sm 是缩图。

| 文件 | 发现 | 说明 |
|---|---|---|
| [actualMirror.png](./actualMirror.png) | [P1-09](./REMEDIATION-PLAN.md#p1-09) | 目录镜像实际是增量下载，计划任务只属于设置面板 |
| [android-strips.png](./android-strips.png) | 对照 | Android 操作对照 |
| [article.png](./article.png) | [P2-20](./REMEDIATION-PLAN.md#p2-20) | 已自动保存、冲突和服务端正文同时出现 |
| [articleConflict.png](./articleConflict.png) | [P2-20](./REMEDIATION-PLAN.md#p2-20) | 已自动保存、冲突和服务端正文同时出现 |
| [articleOff.png](./articleOff.png) | [P2-20](./REMEDIATION-PLAN.md#p2-20) | 已自动保存、冲突和服务端正文同时出现 |
| [base.jpg](./base.jpg) | 对照 | 旧版图鉴对照 |
| [captureDoc.png](./captureDoc.png) | [P2-21](./REMEDIATION-PLAN.md#p2-21) | 快记提示存入收件箱，实际进入 Research |
| [center.png](./center.png) | [P1-10](./REMEDIATION-PLAN.md#p1-10) | 任务中心会把未加载的唯一 P1 报成不存在 |
| [cleaned.png](./cleaned.png) | [P1-15](./REMEDIATION-PLAN.md#p1-15) | 已绑定的附件被全部标成孤儿 |
| [clipqueue.png](./clipqueue.png) | [P0-02](./REMEDIATION-PLAN.md#p0-02)、[P2-23](./REMEDIATION-PLAN.md#p2-23) | Clipper 只换 Token 就清空待同步剪藏；Clipper 队列显示 2 条，实际只有 1 条 |
| [commanddark.png](./commanddark.png) | 对照 | 暗色命令面板对照 |
| [commitError.png](./commitError.png) | [P0-06](./REMEDIATION-PLAN.md#p0-06)、[P2-21](./REMEDIATION-PLAN.md#p2-21) | 清理孤儿能删掉另一页正在写作的附件；快记提示存入收件箱，实际进入 Research |
| [compactDark.png](./compactDark.png) | 对照 | 窄屏暗色对照 |
| [concurrentA.png](./concurrentA.png) | [P0-04](./REMEDIATION-PLAN.md#p0-04) | 同一大纲节点跨端并发被静默覆盖 |
| [concurrentAfter.png](./concurrentAfter.png) | [P0-04](./REMEDIATION-PLAN.md#p0-04) | 同一大纲节点跨端并发被静默覆盖 |
| [conflictmenu.png](./conflictmenu.png) | [P1-14](./REMEDIATION-PLAN.md#p1-14) | 冲突处理层被原同步菜单盖住，文档身份退化成 ID |
| [copyFailed.png](./copyFailed.png) | [P0-03](./REMEDIATION-PLAN.md#p0-03) | 冲突另存副本先销毁唯一草稿，再写副本 |
| [copyReload.png](./copyReload.png) | [P0-03](./REMEDIATION-PLAN.md#p0-03) | 冲突另存副本先销毁唯一草稿，再写副本 |
| [daily390.png](./daily390.png) | 对照 | 今日页 390 像素对照 |
| [deadReload.png](./deadReload.png) | [P0-06](./REMEDIATION-PLAN.md#p0-06) | 清理孤儿能删掉另一页正在写作的附件 |
| [drawer375.png](./drawer375.png) | [P1-14](./REMEDIATION-PLAN.md#p1-14) | 冲突处理层被原同步菜单盖住，文档身份退化成 ID |
| [drawerConflict.png](./drawerConflict.png) | [P1-14](./REMEDIATION-PLAN.md#p1-14) | 冲突处理层被原同步菜单盖住，文档身份退化成 ID |
| [dt320.png](./dt320.png) | [P1-13](./REMEDIATION-PLAN.md#p1-13) | 窄屏任务抽屉点负责人，实际命中委派给 Agent |
| [dt390.png](./dt390.png) | [P1-13](./REMEDIATION-PLAN.md#p1-13) | 窄屏任务抽屉点负责人，实际命中委派给 Agent |
| [dt768.png](./dt768.png) | [P1-13](./REMEDIATION-PLAN.md#p1-13) | 窄屏任务抽屉点负责人，实际命中委派给 Agent |
| [home.png](./home.png) | 对照 | Web 首页对照 |
| [inFlight.png](./inFlight.png) | [P0-06](./REMEDIATION-PLAN.md#p0-06) | 清理孤儿能删掉另一页正在写作的附件 |
| [inbox701.png](./inbox701.png) | [P2-21](./REMEDIATION-PLAN.md#p2-21) | 快记提示存入收件箱，实际进入 Research |
| [lost1.png](./lost1.png) | [P0-01](./REMEDIATION-PLAN.md#p0-01) | 主动退出直接抹掉已入队的离线大纲 |
| [lost2.png](./lost2.png) | [P0-01](./REMEDIATION-PLAN.md#p0-01) | 主动退出直接抹掉已入队的离线大纲 |
| [lost3.png](./lost3.png) | [P0-01](./REMEDIATION-PLAN.md#p0-01) | 主动退出直接抹掉已入队的离线大纲 |
| [mirror1.png](./mirror1.png) | [P1-09](./REMEDIATION-PLAN.md#p1-09) | 目录镜像实际是增量下载，计划任务只属于设置面板 |
| [mirror2.png](./mirror2.png) | [P1-09](./REMEDIATION-PLAN.md#p1-09) | 目录镜像实际是增量下载，计划任务只属于设置面板 |
| [mirrorrun.png](./mirrorrun.png) | [P1-09](./REMEDIATION-PLAN.md#p1-09) | 目录镜像实际是增量下载，计划任务只属于设置面板 |
| [narrow-final.jpg](./narrow-final.jpg) | 对照 | 窄屏交互复查汇总 |
| [native-last.jpg](./native-last.jpg) | 对照 | Android 跨端复查汇总 |
| [native200.png](./native200.png) | [P1-12](./REMEDIATION-PLAN.md#p1-12) | Android 搜索命中却打不开第 201 条之后的任务 |
| [native200sm.png](./native200sm.png) | [P1-12](./REMEDIATION-PLAN.md#p1-12) | Android 搜索命中却打不开第 201 条之后的任务 |
| [native207.png](./native207.png) | [P1-12](./REMEDIATION-PLAN.md#p1-12) | Android 搜索命中却打不开第 201 条之后的任务 |
| [native207later.png](./native207later.png) | [P1-12](./REMEDIATION-PLAN.md#p1-12) | Android 搜索命中却打不开第 201 条之后的任务 |
| [native207latersm.png](./native207latersm.png) | [P1-12](./REMEDIATION-PLAN.md#p1-12) | Android 搜索命中却打不开第 201 条之后的任务 |
| [native207sm.png](./native207sm.png) | [P1-12](./REMEDIATION-PLAN.md#p1-12) | Android 搜索命中却打不开第 201 条之后的任务 |
| [nativeBack.png](./nativeBack.png) | [P1-12](./REMEDIATION-PLAN.md#p1-12) | Android 搜索命中却打不开第 201 条之后的任务 |
| [nativeBacksm.png](./nativeBacksm.png) | [P1-12](./REMEDIATION-PLAN.md#p1-12) | Android 搜索命中却打不开第 201 条之后的任务 |
| [nativeControl.png](./nativeControl.png) | [P1-12](./REMEDIATION-PLAN.md#p1-12) | Android 搜索命中却打不开第 201 条之后的任务 |
| [nativeControlsm.png](./nativeControlsm.png) | [P1-12](./REMEDIATION-PLAN.md#p1-12) | Android 搜索命中却打不开第 201 条之后的任务 |
| [nativeDaily.png](./nativeDaily.png) | 对照 | Android 今日页对照 |
| [nativeDailysm.png](./nativeDailysm.png) | 对照 | Android 今日页对照 |
| [nativeEdit.png](./nativeEdit.png) | [P2-24](./REMEDIATION-PLAN.md#p2-24) | Android 大纲有两套撤销重做 |
| [nativeEditsm.png](./nativeEditsm.png) | [P2-24](./REMEDIATION-PLAN.md#p2-24) | Android 大纲有两套撤销重做 |
| [nativeHome.png](./nativeHome.png) | 对照 | Android 首页对照 |
| [nativeHomesm.png](./nativeHomesm.png) | 对照 | Android 首页对照 |
| [nativeLibrary.png](./nativeLibrary.png) | 对照 | Android 导航对照 |
| [nativeLibrary2.png](./nativeLibrary2.png) | 对照 | Android 资料库对照 |
| [nativeLibrary2sm.png](./nativeLibrary2sm.png) | 对照 | Android 资料库对照 |
| [nativeLibrarysm.png](./nativeLibrarysm.png) | 对照 | Android 导航对照 |
| [nativeOffline.png](./nativeOffline.png) | [P0-04](./REMEDIATION-PLAN.md#p0-04)、[P2-24](./REMEDIATION-PLAN.md#p2-24) | 同一大纲节点跨端并发被静默覆盖；Android 大纲有两套撤销重做 |
| [nativeOfflinesm.png](./nativeOfflinesm.png) | [P0-04](./REMEDIATION-PLAN.md#p0-04)、[P2-24](./REMEDIATION-PLAN.md#p2-24) | 同一大纲节点跨端并发被静默覆盖；Android 大纲有两套撤销重做 |
| [nativeQuery.png](./nativeQuery.png) | [P1-12](./REMEDIATION-PLAN.md#p1-12) | Android 搜索命中却打不开第 201 条之后的任务 |
| [nativeQuery2.png](./nativeQuery2.png) | [P1-12](./REMEDIATION-PLAN.md#p1-12) | Android 搜索命中却打不开第 201 条之后的任务 |
| [nativeQuery2sm.png](./nativeQuery2sm.png) | [P1-12](./REMEDIATION-PLAN.md#p1-12) | Android 搜索命中却打不开第 201 条之后的任务 |
| [nativeQuerysm.png](./nativeQuerysm.png) | [P1-12](./REMEDIATION-PLAN.md#p1-12) | Android 搜索命中却打不开第 201 条之后的任务 |
| [nativeRecover.png](./nativeRecover.png) | [P0-04](./REMEDIATION-PLAN.md#p0-04)、[P2-24](./REMEDIATION-PLAN.md#p2-24) | 同一大纲节点跨端并发被静默覆盖；Android 大纲有两套撤销重做 |
| [nativeRecoversm.png](./nativeRecoversm.png) | [P0-04](./REMEDIATION-PLAN.md#p0-04)、[P2-24](./REMEDIATION-PLAN.md#p2-24) | 同一大纲节点跨端并发被静默覆盖；Android 大纲有两套撤销重做 |
| [nativeScroll.png](./nativeScroll.png) | 对照 | Android 滚动对照 |
| [nativeScrollsm.png](./nativeScrollsm.png) | 对照 | Android 滚动对照 |
| [nativeTasks.png](./nativeTasks.png) | [P1-12](./REMEDIATION-PLAN.md#p1-12) | Android 搜索命中却打不开第 201 条之后的任务 |
| [nativeTaskssm.png](./nativeTaskssm.png) | [P1-12](./REMEDIATION-PLAN.md#p1-12) | Android 搜索命中却打不开第 201 条之后的任务 |
| [nativeWrite.png](./nativeWrite.png) | [P2-24](./REMEDIATION-PLAN.md#p2-24) | Android 大纲有两套撤销重做 |
| [nativeWritesm.png](./nativeWritesm.png) | [P2-24](./REMEDIATION-PLAN.md#p2-24) | Android 大纲有两套撤销重做 |
| [off1.png](./off1.png) | 对照 | 离线写入对照 |
| [offAfter.png](./offAfter.png) | 对照 | 恢复联网对照 |
| [offReload.png](./offReload.png) | 对照 | 离线刷新对照 |
| [p1click.png](./p1click.png) | [P1-10](./REMEDIATION-PLAN.md#p1-10) | 任务中心会把未加载的唯一 P1 报成不存在 |
| [p1drawer.png](./p1drawer.png) | [P1-13](./REMEDIATION-PLAN.md#p1-13) | 窄屏任务抽屉点负责人，实际命中委派给 Agent |
| [p1empty.png](./p1empty.png) | [P1-10](./REMEDIATION-PLAN.md#p1-10) | 任务中心会把未加载的唯一 P1 报成不存在 |
| [p1present.png](./p1present.png) | [P1-10](./REMEDIATION-PLAN.md#p1-10) | 任务中心会把未加载的唯一 P1 报成不存在 |
| [projectCount.png](./projectCount.png) | [P1-11](./REMEDIATION-PLAN.md#p1-11) | 项目统计把样本长度当总数 |
| [projectSmall.png](./projectSmall.png) | [P1-11](./REMEDIATION-PLAN.md#p1-11) | 项目统计把样本长度当总数 |
| [quick.png](./quick.png) | [P2-21](./REMEDIATION-PLAN.md#p2-21) | 快记提示存入收件箱，实际进入 Research |
| [quickadd-failure.png](./quickadd-failure.png) | [P2-26](./REMEDIATION-PLAN.md#p2-26) | Quick-Add E2E 将任务键和标题当同一字段 |
| [receipt.png](./receipt.png) | [P0-05](./REMEDIATION-PLAN.md#p0-05) | 全库 ZIP 导出成功，两个已绑定附件均不在包内 |
| [resolve320.png](./resolve320.png) | [P1-14](./REMEDIATION-PLAN.md#p1-14) | 冲突处理层被原同步菜单盖住，文档身份退化成 ID |
| [resolve375.png](./resolve375.png) | [P1-14](./REMEDIATION-PLAN.md#p1-14) | 冲突处理层被原同步菜单盖住，文档身份退化成 ID |
| [resolve390.png](./resolve390.png) | [P1-14](./REMEDIATION-PLAN.md#p1-14) | 冲突处理层被原同步菜单盖住，文档身份退化成 ID |
| [resolveDesktop.png](./resolveDesktop.png) | [P1-14](./REMEDIATION-PLAN.md#p1-14) | 冲突处理层被原同步菜单盖住，文档身份退化成 ID |
| [review-doc.jpg](./review-doc.jpg) | 对照 | 文档与冲突复查汇总 |
| [sync.png](./sync.png) | [P1-09](./REMEDIATION-PLAN.md#p1-09) | 目录镜像实际是增量下载，计划任务只属于设置面板 |
| [taskDetail360.png](./taskDetail360.png) | [P1-13](./REMEDIATION-PLAN.md#p1-13) | 窄屏任务抽屉点负责人，实际命中委派给 Agent |
| [tasks360.png](./tasks360.png) | [P1-10](./REMEDIATION-PLAN.md#p1-10) | 任务中心会把未加载的唯一 P1 报成不存在 |
| [tasksFilter.png](./tasksFilter.png) | [P1-10](./REMEDIATION-PLAN.md#p1-10) | 任务中心会把未加载的唯一 P1 报成不存在 |
| [uxreview-final.png](./uxreview-final.png) | 对照 | 审查画面汇总 |
| [webAfterNative.png](./webAfterNative.png) | [P0-04](./REMEDIATION-PLAN.md#p0-04) | 同一大纲节点跨端并发被静默覆盖 |
| [webB.png](./webB.png) | [P0-04](./REMEDIATION-PLAN.md#p0-04) | 同一大纲节点跨端并发被静默覆盖 |
| [wrap320.png](./wrap320.png) | [P1-13](./REMEDIATION-PLAN.md#p1-13) | 窄屏任务抽屉点负责人，实际命中委派给 Agent |
| [wrong-orphans.png](./wrong-orphans.png) | [P1-15](./REMEDIATION-PLAN.md#p1-15) | 已绑定的附件被全部标成孤儿 |
| [zipSuccess.png](./zipSuccess.png) | [P0-05](./REMEDIATION-PLAN.md#p0-05) | 全库 ZIP 导出成功，两个已绑定附件均不在包内 |

## 同批资料

[audit-data.json](./audit-data.json) 是早期子集，以 [findings.json](./findings.json) 为准。日志保留原行号，机器私有路径已替换；原名中的冒号改为短横线。

[actual-download.zip](./actual-download.zip) · [afterSignout2.txt](./afterSignout2.txt) · [android-guard.log](./android-guard.log) · [apk-audit.log](./apk-audit.log) · [article.log](./article.log) · [artifacts.log](./artifacts.log) · [bridge.log](./bridge.log) · [browser.log](./browser.log) · [budget.log](./budget.log) · [check:static-2.log](./check-static-2.log) · [clip-run.log](./clip-run.log) · [clip-ver.log](./clip-ver.log) · [conflict-sql.txt](./conflict-sql.txt) · [contract-proof.json](./contract-proof.json) · [db-audit.json](./db-audit.json) · [full-e2e.log](./full-e2e.log) · [gates.txt](./gates.txt) · [guard-refs.txt](./guard-refs.txt) · [inflight.log](./inflight.log) · [isolated-pw.log](./isolated-pw.log) · [isolated-space.log](./isolated-space.log) · [knip-proof.json](./knip-proof.json) · [lint-2.log](./lint-2.log) · [md-run1.zip](./md-run1.zip) · [migration.log](./migration.log) · [mobile-conflict.log](./mobile-conflict.log) · [mobile-policy.log](./mobile-policy.log) · [monotonic.json](./monotonic.json) · [native-sql.txt](./native-sql.txt) · [perf.log](./perf.log) · [project-data.log](./project-data.log) · [receipt.log](./receipt.log) · [rust2.log](./rust2.log) · [scale.log](./scale.log) · [sidecar.log](./sidecar.log) · [tagcheck.log](./tagcheck.log) · [test-2.log](./test-2.log) · [trust-check.json](./trust-check.json) · [typecheck.log](./typecheck.log) · [unit.log](./unit.log) · [verify-ci-after.log](./verify-ci-after.log) · [verify-ci.log](./verify-ci.log) · [wiring.json](./wiring.json) · [zip.log](./zip.log)

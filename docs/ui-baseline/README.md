# Inkade UI/UX 视觉基线库（`docs/ui-baseline/`）

本目录是 Inkade 的**活视觉基线档案（Living Visual Baseline）**：将全站关键页面、交互态、多视口、多皮肤及标杆竞品（Linear 2026）的实机截图与页面源码资料成对沉淀在仓库中，避免每次做 UI/UX 评审或改造时从零盲扫或凭想象讨论视觉。

---

## 一、使用流程（以后每次做 UI/UX 必须遵循）

1. **先看存量基线，再按需增量采集**：
   - 启动任何 UI/UX 评审、设计改版或缺陷排查前，先读 [INDEX.md](./INDEX.md) 与 [manifest.json](./manifest.json)，直接查看目标页面已有截图与源码入口。
   - **不重复全站重拍**：只针对以下两类情况运行浏览器采集：
     1. `manifest.json` 中该截图的 `commitSha` 落后于当前相关页面的最新改动；
     2. 本次任务关心的具体交互态、皮肤或视口在 [INDEX.md](./INDEX.md) 中标为 `⬜ 待补采`。
2. **改完功能必须同步刷新对应截图**：
   - 只要 PR/Wave 修改了某页面的布局、视觉样式、交互态、文案或皮肤 Token，**必须在同一波次验收收口时重拍受影响页面的基线截图**，原地覆写 `captures/<screen>/...`，并更新 `manifest.json` 中的 `commitSha` 与 `capturedAt`。
   - 保持目录克制：只保留**规范命名、去重后的代表性帧**，禁止把调试草稿、放大裁剪杂图、临时 `.ts`/`.json` 探测产物塞进本目录。

---

## 二、哪些状态应该常驻基线？缺了什么状态时再去补充？

### A. 常驻必保的核心状态（每个主页面至少保留 3–5 帧）
| 类别 | 必拍基准态 | 作用 |
| :--- | :--- | :--- |
| **桌面主态** | `1440×900` · `inkade` 浅色（默认） | 验证信息层级、默认栏宽、留白与首屏 2 秒可读性 |
| **暗色基准** | `1440×900` · `inkade` 暗色（关键页面） | 验证明度阶差（`--background` / `--card` / `--popover`）与暗色对比度 |
| **移动响应** | `390×844` · 浅色 | 验证移动端底栏、折叠导航、无横向溢出与触控热区 |
| **核心视图切换** | 仅对多视图页（Tasks 清单/看板、Library 四视图+高亮面、Space 三 Tab、Document 正文/Inspector/批注） | 验证视图切换一致性与功能完整性 |
| **皮肤对照抽样** | 代表性皮肤（`linear` / `sketch` / `xp` / `windows-98`）各 1–2 页 | 守卫皮肤特异性覆盖（Card / Badge / 导航）不回潮 |

### B. 缺了什么状态时按需补充（不要为了凑数盲拍）
当你要改或审以下场景且 `INDEX.md` 中尚无对应截图时，按需补采并登记到 `manifest.json`：
1. **平板中间断点（`768×1024` / `1024×768`）**：当改动导航折叠、工具栏换行、表格横滚或触控热区时补拍。
2. **空态（Empty State）与首启冷态**：当改动无数据引导、筛选无结果或新建流程时补拍（如空 Tasks / 空 Library / 空 Inbox / `/trash` 有数据态）。
3. **加载态（Loading / Skeleton）**：当改动骨架屏、首屏水合或排查 CLS 跳变时补拍（如 `DocumentDetailSkeleton`、`LibraryGridSkeleton`、侧栏 `PINNED` 骨架）。
4. **错误态（404 / 401 / 500 / 离线冲突）**：当改动错误兜底、单通道认证横幅或离线同步恢复时补拍。
5. **复杂交互浮层与子形态**：当改动 Side Peek 侧览、Split Pane 双栏、Clip 剪藏文档、PDF 精读、Slash `/` 与 `[[` 触发菜单、Wikilink HoverCard、设置页其余 9 个子页时补拍。
6. **跨端与双语**：当改动 i18n 文案或移动/插件界面时，按需补拍 `zh-CN` / `en-US` 双语对照及 Mobile / Clipper 实机帧。

---

## 三、命名与体积纪律

- 路径规范：`captures/<screen>/<state>-<viewport>[-<skin>][-<theme>].png`（例如 `captures/tasks/list-1440-light.png`、`captures/document/article-1440-linear-dark.png`）。
- 竞品参考图放 `captures/references/<product>/`，仅存实机采集的高信息密度参考帧。
- 单张截图控制在合理分辨率（常规 1440×900 / 1280×800 / 768×1024 / 390×844，避免无意义 4K 巨图），使整个 `docs/ui-baseline/` 长期保持轻盈易拉取。

# Inkade 旗舰级浏览器剪藏插件架构设计文档（`@inkade/clipper`）

> **设计准则**：基于 MIT 协议的 `defuddle` 清洗引擎与声明式模板生态设计，结合 Inkade 统一知识库与外部 Agent 原生联动能力，构建 **100% 宽松开源许可（MIT / Apache-2.0 / BSD / ISC）**、全栈 TypeScript 单一真相源驱动的跨浏览器 MV3 扩展。

---

## 一、开源许可边界与技术选型

### 1.1 为什么基于 MIT 积木独立构建 `@inkade/clipper`？

| 评估维度 | 上游通用 MV3 剪藏项目 | Inkade 最终决策 |
| :--- | :--- | :--- |
| **开源协议** | 严守仓库第一铁律：全依赖仅允许 MIT/Apache-2.0/BSD/ISC | **禁止引入 AGPL / GPL / BSL 或未批准 MPL 传递依赖**，保持洁净 MIT 架构 |
| **工程栈** | Webpack / `webextension-polyfill`（MPL-2.0）等传统栈 | `@inkade/clipper` 采用 **Bun.build + React 19 + `@inkade/core` + `@inkade/sdk` + `@inkade/i18n`**，手写轻量 `webext.ts` 与打包校验脚本，0 MPL/AGPL 传递依赖 |
| **核心提取** | 复用 MIT **`defuddle/full`**（内置 26 站点 Extractor、MathML→LaTeX、Shadow DOM 拍平） | **复用 MIT `defuddle/full`** + 增强 Shadow DOM 克隆拍平 + **自研 8 个中文/视频站点 `SiteAdapter`** |
| **写入 Sink** | 本地 URI / 剪贴板写入 | 原生直连 `@inkade/sdk`（REST + Scoped Token + 乐观锁 + SSE/RAG/Daily/ADE） |
| **Agent 联动** | 静态导入为主 | **Side Panel 语义回忆（Hybrid RAG）+ 一键入今日 Daily 大纲 + 派发 `AdeThreadBinding`** |

---

## 二、整体分层架构（5 入口分离 + 零污染隔离）

```mermaid
flowchart TB
    subgraph WebPage["宿主网页环境"]
        DOM["页面 DOM / Selection / Media"]
        Shadow["Shadow DOM (#inkade-clipper-root)<br/>W3C 高亮叠加层 / 划词浮条 / Region Picker / Reader / Toast"]
    end

    subgraph ContentScripts["Content Scripts（全部 IIFE 经典脚本）"]
        Loader["content-loader.js (< 10KB)<br/>document_idle 探测 + 右键元素追踪 + 按需唤起"]
        Extractor["content-extractor.js (无 React)<br/>Shadow DOM 拍平 + SiteAdapters + defuddle/full + W3C 锚点"]
        PageUI["content-page-ui.js (Shadow DOM UI)<br/>HighlightOverlay + SelectionToolbar + RegionPicker + Reader + Toast"]
    end

    subgraph ExtensionCore["Background & Extension Pages（ESM）"]
        BG["background.js (Service Worker)<br/>右键菜单 / 快捷键 / DNR 防盗链 / 跨域 Proxy Fetch / 异步镜像队列 / 离线队列"]
        Popup["popup.tsx (极速剪藏面板)"]
        SidePanel["sidepanel.tsx (Chrome Side Panel / Firefox Sidebar)<br/>已剪状态 & 高亮管理 / Hybrid 语义回忆 / ADE 派发台"]
        Options["options.tsx (连接配置 / 模板编辑器 / 站点规则 / BYOK AI / 权限与诊断)"]
    end

    subgraph Shared["Inkade 共享内核与服务端"]
        Core["@inkade/core (URL 归一化 / W3C 锚点 / 模板 Schema)"]
        ClipCore["@inkade/clipper-core (defuddle / Turndown / Liquid / SiteAdapters)"]
        SDK["@inkade/sdk & Server REST (/clips/lookup, /clips/ingest-url, /documents, /highlights, /thread-bindings, /search/semantic)"]
    end

    DOM --> Loader
    Loader -->|"按需注入"| Extractor
    Loader -->|"按需注入"| PageUI
    Extractor --> DOM
    PageUI --> Shadow
    ContentScripts <-->|"runtime.sendMessage / tabs.sendMessage"| BG
    Popup <--> BG
    SidePanel <--> BG
    Options <--> BG
    ExtensionCore --> Core
    ExtensionCore --> ClipCore
    ExtensionCore --> SDK
```

### 2.1 运行时打包铁律（Runtime Split：宿主注入脚本与扩展本地页解耦）

1. **Content Scripts（`content-loader.js`、`content-extractor.js`、`content-page-ui.js`）必须打包为 `format: "iife"`**：
   - MV3 声明式 `content_scripts` 与 `chrome.scripting.executeScript` 以 classic script 语义加载文件，禁止顶层 `export`/`import` 语句。
   - `scripts/verify-bundles.ts` 在每次构建后使用语法校验与特征检测强制验证所有 content script 产物的 classic script 合法性。
2. **宿主注入脚本极简隔离，扩展本地页共享旗舰能力**：
   - `content-loader.js` 不包含 React、Defuddle、Turndown，体积压制在 `<= 15 KB`，未命中的网页零额外内存开销。
   - `content-extractor.js` 不加载 React，专注 DOM 克隆、站点适配、Defuddle 解析与 W3C `TextQuoteSelector` 上下文提取。
   - `content-page-ui.js` 通过 `@inkade/clipper-core/dom` 彻底与 `defuddle`、`@inkade/editor`、懒加载多图标包解耦，全部样式和 DOM 封装在 `#inkade-clipper-root` 的 ShadowRoot 中（同步扩展明暗/强调色令牌，支持域名屏蔽表与无障碍高对比 Reader），绝不污染宿主页面。
   - **扩展本地页（`popup.html`、`sidepanel.html`、`options.html`）** 直接从本地磁盘加载，共享主应用同一套 `@inkade/ui/appearance`（10 套 Control UI 皮肤 + 5 套语义图标包 + 跟随主应用外观自动同步）、`@inkade/ui/composites`（`TagChipsInput`、`StepperNumberInput`、`SettingsGroup`）及按需子路径 `@inkade/editor/{render,composer,template}`（文档优先富文本剪藏画布与语义 Liquid 模板编辑器）。
3. **Chrome/Edge 与 Firefox 分端生成 Manifest**：
   - `dist/chrome/`（同步至 `dist/`）：`background.service_worker` + `side_panel` + `permissions: ["activeTab", "storage", "contextMenus", "scripting", "sidePanel", "declarativeNetRequestWithHostAccess"]`（无 Firefox 专属字段，`commands` 中带 `suggested_key` 严格 ≤ 4 个）。
   - `dist/firefox/`：`background.scripts` + `sidebar_action` + `browser_specific_settings.gecko`（无 Chrome 专属 `sidePanel` 权限）。

---

## 三、核心子系统设计

### 3.1 `@inkade/core` 单一真相源增强（`packages/core/src/clipper.ts`）

- **`normalizeClipUrl(rawUrl, options?)`**：统一小写协议与主机名、剥离 `#hash`、规范化尾斜杠、自动剔除追踪参数（`utm_*`、`fbclid`、`gclid`、`spm`、`ref_src`、`igsh`、`igshid`、`vd_source`、`share_source` 等）并对剩余 Query 按键排序。后端 `GET /api/v1/clips/lookup` 与前端查重完全共用此算法。
- **`matchHighlightAnchor(text, anchor)` & `buildHighlightContextFromText`**：将 W3C 三重上下文模糊匹配算法（精确匹配 + 上下文相似度消歧 → 空白折叠大小写不敏感匹配 → 长段首部分锚点容错回退）从 UI 包下沉至 `@inkade/core`，让 Web `ArticleReader` 与浏览器插件原生网页叠加层共用同一套定位引擎。
- **`ClipperTemplate` Zod Schema 与云端同步标记**：通过 `CLIPPER_TEMPLATE_MARKER` 将扩展自定义模板序列化存储在现有 `/api/v1/templates`（`kind: "clip"`）中，无需新增数据库表即可实现跨设备模板同步。

### 3.2 精准查重 API（`GET /api/v1/clips/lookup`）

- 解决旧版 `documents.list({ kind: "clip", limit: 50 })` 超过 50 篇即失效的缺陷。
- 服务端严格经过 `principalMiddleware` 与 `evaluateScopeAccess(principal.scope, "read", ...)` 过滤，受限 Token 绝不会探测到无权 Space 内的剪藏。
- 一次返回 `{ found, normalizedUrl, document, highlights, threadBindings }`，同时驱动 **Loader 高亮回显决策**、**Popup 已剪提示** 与 **Side Panel 状态面板**。

### 3.3 双层扩展机制：Code `SiteAdapter` + 声明式模板引擎

```mermaid
flowchart LR
    URL["当前页面 URL + DOM"] --> M1{"匹配 Code SiteAdapter?"}
    M1 -->|"命中 (微信/知乎/小红书/即刻/豆瓣/V2EX/小宇宙/视频字幕)"| A1["SiteAdapter 提取 + 元数据 + Variables"]
    M1 -->|"未命中"| M2["Shadow DOM 拍平 + defuddle/full (26 内置站点 + 通用清洗)"]
    A1 --> M3["Turndown GFM 增强转换 (表格/任务列表/代码语言/删除线)"]
    M2 --> M3
    M3 --> T1{"匹配 Template Trigger?<br/>(regex / url-prefix / glob / schema-type)"}
    T1 -->|"命中最佳模板"| T2["变量求值 (meta/schema/selector/AI Prompt) + Pipes 过滤器 + if/for 控制流"]
    T1 -->|"默认模板"| T2
    T2 --> Out["RenderedClipPlan<br/>(title, markdown, tags, properties, spaceId, dailyLine)"]
```

- **代码级 `SiteAdapter`（8 个高频中文/视频专精 + `defuddle/full` 26 站点）**：
  - 支持 **Feed 流右键精准捕获**：`content-loader` 在捕获阶段记录右键点击位置元素，知乎/小红书/即刻/豆瓣等 Feed 流中右键任意单条即可直接锁定对应卡片，不混入无关条目或评论。
  - 统一输出标准 `ExtractedArticle`（含 `variables`、`imageUrls`、`htmlSnapshot`）。
- **声明式模板与过滤器系统**：
  - 触发器支持：`url-prefix`、`glob`、`regex`、`schema-type`（Schema.org `@type`），按优先级自动推荐和切换。
  - 内置 **24 个纯函数管道过滤器**：字符串排版（`trim`、`lower`、`upper`、`capitalize`、`title`、`replace`、`slice`、`truncate`、`strip_tags`、`markdown`、`blockquote`、`callout`、`wikilink`、`slug`、`encode_uri`）、集合数据（`split`、`join`、`first`、`last`、`length`、`unique`、`map`、`default`、`json`）、日期格式化（`date`）。
  - 逻辑指令支持：`{% if ... %}...{% else %}...{% endif %}` 与 `{% for item in list %}...{% endfor %}`。
  - 原生直通 Inkade 数据模型：直接输出 `targetSpaceId`、`tags`、`properties`（带 `text/number/boolean/list/date` 类型校验写入 `document.properties`）、以及 `appendToDaily` 自动追加今日 Daily 节点。

### 3.4 高可靠异步图片镜像 & DNR 防盗链

```mermaid
sequenceDiagram
    participant Ext as Extension / Popup
    participant API as Inkade Server
    participant BG as Background Service Worker
    participant CDN as 第三方图床 (微信/知乎/豆瓣等)

    Ext->>API: 1. POST /api/v1/documents (先秒存正文与外链 URL, v=1)
    API-->>Ext: 201 Created (doc.id, version=1) -> 立即响应用户
    Ext->>BG: 2. 派发异步镜像 & 快照任务
    Note over BG,CDN: 已挂载 DNR 规则自动注入合法 Referer 破除防盗链
    BG->>API: 3. 上传 snapshot.html 附件
    loop 并发度=4, 上限 30 张 / 单图≤15MB / 总计≤60MB
        BG->>CDN: 拉取图片字节 (可选 OffscreenCanvas 转 WebP)
        BG->>API: POST /api/v1/attachments
    end
    BG->>API: 4. PATCH /api/v1/documents/:id (expectedVersion=1, 替换图片链接)
    alt 正常成功
        API-->>BG: 200 OK (v=2)
    else 用户在镜像期间已编辑 (409 VERSION_CONFLICT)
        API-->>BG: 409 Conflict
        Note over BG: 静默保留用户最新编辑，不覆盖正文
    end
```

### 3.5 Agent 深度联动与离线可靠能力

1. **Chrome Side Panel / Firefox Sidebar 伴随面板**：
   - 自动跟随当前标签页刷新状态；
   - **Capture & Highlights**：已剪藏详情、模板切换、区域框选/阅读器入口、页内高亮列表（点击跳到原文位置 + 原地编辑/换色/删评）；
   - **Related Knowledge**：自动请求 `client.searchSemantic`（Hybrid RRF，自动兼容回退 BM25），浮现个人知识库相关研究与历史剪藏，一键复制 `[[双链]]`；
   - **Dispatch to ADE**：一键创建带完整 `selectionAnchor` 和原文链接的 `AdeThreadBinding`（`status: "queued"`），可选同时写入今日 Daily 大纲，供任意已连接 Agent（如 Claude Code / Codex / Cursor 等）认领执行。
2. **可选 BYOK AI Interpreter**：
   - 原生 `fetch` 适配 OpenAI Compatible / Anthropic / Gemini（0 外部重型 SDK），支持模板 `{{"prompt"}}` 变量自动求值及一键生成摘要与标签；`apiKey` 严格隔离在 `storage.local`（不进 `storage.sync`）。
3. **离线队列与自动恢复**：
   - 断网或服务端暂时不可用时，所有剪藏、高亮、Daily 追加与 ADE 派发操作自动持久化入 `storage.local` 离线队列并更新 Badge 待同步计数，恢复后 FIFO 自动补偿提交。

### 3.6 连接变更后台单写者闸门（P0-02）

连接 `(serverUrl, token)` 是离线队列、草稿与标签缓存的作用域边界。旧实现由 Options UI 直接写设置再清扫不同 scope 的队列/草稿：只换 Token 就会静默清空未同步剪藏，且从未验证新旧身份。现在所有连接变更必须走 Background 单写者：

- **唯一入口**：UI 发送 `INKADE_CHANGE_CONNECTION`（`apps/clipper/src/ui/shared/connection-change.ts`），后台 `handlers/connection.ts` 调用 `core/connection-gate.ts` 的 `applyClipperConnectionChange()`；该 Promise 链互斥锁串行化「设置 + 封存槽 + 队列」的全部读改写。UI 侧 `saveClipperSettings()` 遇到作用域变化直接抛 `ClipperConnectionGateRequiredError`，不得绕过。
- **无确认默认阻断**：预检发现旧 scope 有待同步队列/草稿/死信时返回结构化 `conflict`（条数、身份核对、可用动作）；一字节都不写。
- **五种处置**：`migrate`（仅当 `whoami` 同时验明同一 `userId`/`actor`、同一 `workspaceId` 且新 Token 具备 `append` 以上权限；离线或身份不一致一律拒绝）、`archive`（默认，按原 scope 封存到 `CLIPPER_SCOPE_QUARANTINE_KEY`，新连接不可见也绝不代发）、`export`（生成带 SHA-256 的可验证 JSON 备份，导出后才解锁显式 `discard`）、`discard`、`cancel`。
- **中断原子性**：封存槽先写、再移除活动队列、最后写设置；设置双区写入失败会回滚 sync 半边。任何中断后，后台启动或下一次闸门调用执行 `reconcileClipperScopeState()`：恢复当前 scope 的封存槽并把外来 scope 的队列重新封存。恢复原连接即可完整找回原剪藏；扩展重载后封存槽仍在 `storage.local`。
- **身份缓存**：`CLIPPER_VERIFIED_IDENTITY_KEY` 只记录非密钥的 scope 指纹 + `whoami` 身份，供离线时用「旧连接缓存身份 + 新连接实测身份」核对；无法核对时禁止迁移。

**供 P2-23 队列快照投影复用的接口**：`INKADE_OFFLINE_QUEUE_SNAPSHOT` → `readClipperQueueSnapshot()`，在同一后台单写者锁内返回 `{ scopeKey, items, counts: { pending, retryWait, deadLetter, evicted, total } }`，只包含当前连接 scope 可见的队列项（外来 scope 与封存项不会出现）。队列本身的写入继续由 `INKADE_ENQUEUE_OFFLINE_ACTION` / `INKADE_FLUSH_OFFLINE_QUEUE` 与 `withOfflineQueueLock` 负责；投影层不要自行读 `CLIPPER_OFFLINE_QUEUE_KEY`。

---

## 四、目录结构规划

```text
packages/clipper-core/                # 跨扩展与服务端共享的网页提取核心
├── src/
│   ├── adapters/                     # 8 个中文/视频专精 SiteAdapter + 注册表
│   ├── templates/                    # 24 过滤器 + Liquid 模板编译器 + 预设模板
│   ├── extractor.ts                  # defuddle/full + SiteAdapter + W3C 选区锚点
│   ├── markdown.ts                   # Turndown + GFM / KaTeX Markdown 转换
│   └── shadow-dom.ts                 # 无侵入开放 Shadow DOM 克隆拍平

apps/clipper/
├── manifest.json                     # 兼容保留 / 构建校验源
├── popup.html / sidepanel.html / options.html
├── assets/icons/                     # 构建期生成的 16/32/48/128 PNG 图标
├── scripts/
│   ├── generate-icons.ts             # 零依赖 PNG 品牌图标生成器
│   ├── manifests.ts                  # Chrome / Firefox 分端 Manifest 生成器
│   ├── build.ts                      # IIFE + ESM 分流混淆压缩构建器
│   └── verify-bundles.ts             # 产物、Classic Script 语法、Manifest 与体积门禁
└── src/
    ├── shared/
    │   ├── webext.ts                 # 跨浏览器 Promise/Callback WebExtension API 桥接
    │   └── storage.ts                # 设置 / 模板 / 离线队列 / AI 配置存储管理
    ├── core/
    │   ├── dnr-rules.ts              # declarativeNetRequest 图床防盗链 Referer 规则
    │   ├── image-mirror.ts           # 并发图片镜像 + WebP 压缩 + 409 乐观锁回写
    │   ├── sync.ts                   # 查重 / Clip / Highlight / Daily / ADE Dispatch
    │   ├── interpreter.ts            # BYOK AI Interpreter (OpenAI / Anthropic / Gemini)
    │   ├── offline-queue.ts          # 持久化离线同步队列与 FIFO 补偿器
    │   └── templates.ts              # 剪藏模板预设与云端同步适配
    ├── background/
    │   └── index.ts                  # Service Worker：菜单、快捷键、镜像后台任务、CORS Proxy、DNR
    ├── content/
    │   ├── loader.ts                 # <10KB 懒加载入口 + Feed 右键目标跟踪
    │   ├── extractor-entry.ts        # 按需注入抓取 IIFE 入口
    │   ├── highlight-renderer.ts     # 宿主文本索引 + Range ClientRects 算子
    │   ├── page-ui-styles.ts         # Shadow DOM 隔离样式表
    │   ├── SelectionToolbar.tsx      # 划词悬浮工具条
    │   ├── HighlightOverlay.tsx      # 双向 W3C 高亮叠加层 & Popover
    │   ├── RegionPicker.tsx          # 键盘可调网页区域框选器
    │   ├── ReaderOverlay.tsx         # 内置安全 Reader View
    │   ├── ToastHost.tsx             # 右下角通知栈
    │   └── page-ui-entry.tsx         # Shadow DOM 容器挂载与消息总线
    └── ui/
        ├── styles.css                # Tailwind v4 + @inkade/ui/styles.css 主题入口
        ├── theme.ts                  # 系统深浅色偏好同步 (.dark Token)
        ├── popup.tsx                 # 极速剪藏主弹窗 (@inkade/ui/primitives)
        ├── sidepanel.tsx             # 3 标签页伴随工作台 (@inkade/ui/primitives)
        ├── TemplateManager.tsx       # 可视化模板管理器 & 云同步面板 (@inkade/ui/primitives)
        └── options.tsx               # 多分区完整设置页 (@inkade/ui/primitives)
```

## Control UI 皮肤与预算边界（Wave 5）

- **按需 CSS**：`apps/clipper/src/ui/styles.css` 在 `@inkade/ui/styles.css` 之后引入
  `@inkade/ui/control-ui-clipper.css`（约 23 个基础 recipe + `theme.css`，当前产出约 435 KB）；
  严禁引入全量 Control UI 样式表。
- **皮肤作用域**：`popup.tsx` / `sidepanel.tsx` / `options.tsx` 以 `<InkadeSkinBoundary>` 包裹根组件，
  仅将 `data-skin` 挂在内容子树；`page-ui-entry.tsx` 的 Shadow DOM 不含 Control UI recipe，
  因此不包裹 SkinBoundary（保持 0 CU 组件）。
- **组件入口**：扩展只从 `@inkade/ui/primitives`（轻量原语）与 `@inkade/ui/composites`
  （`TagChipsInput` 等纯件）导入；`CodeDiff` / `Resizable*` / `Timeline*` 等重型适配器只存在于
  `@inkade/ui` 主入口，绝不进入扩展打包图。
- **预算门禁**（`apps/clipper/scripts/verify-bundles.ts`）：
  - `content-loader.js <= 15 KB`；
  - `styles.css <= 500 KB`（拦截全量 Control UI CSS 误引入）；
  - `popup.js <= 48 KB`、`sidepanel.js <= 48 KB`、`options.js <= 96 KB`；
  - 全部 JS 产物扫描并断言不含 `useVirtualizer` / `virtual-core` / `react-resizable-panels` /
    `getPanelGroupElement` / `diffArrays` / 全量样式表引用标记。

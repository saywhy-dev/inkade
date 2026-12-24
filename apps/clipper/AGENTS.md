# apps/clipper/AGENTS.md

Clipper 扩展专属约束（继承根 [AGENTS.md](../../AGENTS.md)）。

- **零 Zod 轻量边界**：运行时源码（尤其 `content-extractor.js`、`content-page-ui.js`、`background.js`）仅导入 `@inkade/core/clipper-lite`、`@inkade/core/pure` 或 `@inkade/core/protocol-lite`，严禁导入 `@inkade/core` 根 barrel 或引入 Zod/重型解析器。
- **MV3 多目标构建**：`apps/clipper/scripts/build.ts` 同时输出 `dist/chrome`、`dist/firefox` 并镜像一份至 `dist/` 根目录（向后兼容未打包加载）；修改扩展后跑 `bun run --cwd apps/clipper build && bun run --cwd apps/clipper verify`。
- **产物预算与门禁**：`apps/clipper/scripts/verify-bundles.ts`（含 `bundle-attribution.ts`）执行双档体积守卫（软告警 `content-loader.js <= 15 KB`、`content-page-ui.js <= 650 KB`、`background.js <= 1250 KB`；防灾难硬顶 `64 KB / 1024 KB / 2500 KB`）及 classic script 语法、禁用 `useVirtualizer`/`react-resizable-panels`/`diffArrays`/Zod 标记与双端 manifest 完整性硬检。
- **共享外观、图标与存储键**：本地页共享 `@inkade/ui/appearance`、`@inkade/ui/primitives`、`@inkade/ui/composites` 与 `@inkade/ui/control-ui-clipper.css`（禁引全量 Control UI CSS）及语义图标包；全部文案走 `@inkade/i18n`；存储键集中定义于 `src/shared/storage/area.ts`（`inkade-arch/no-raw-clipper-keys`）。
- **架构指针**：见 [docs/CLIPPER-ARCHITECTURE.md](../../docs/CLIPPER-ARCHITECTURE.md)。

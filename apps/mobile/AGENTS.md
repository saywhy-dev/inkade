# apps/mobile/AGENTS.md

移动端专属约束（继承根 [AGENTS.md](../../AGENTS.md)）。

- **路由壳体积**：`apps/mobile/app/**` 每文件 `<= 220` 行（`bun run check:health:strict`），仅保留薄组合壳；`src/{api,storage,sync}` 禁依赖 UI/`app/**`，`src/components/native` 禁依赖 `features/**` 或 `app/**`。
- **离线编辑器产物**：改动 `apps/mobile`、`packages/editor`、`packages/editor-host` 或 `packages/core/src/{mobile-bridge.ts,theme}` 后，必跑 `bun run prepare:mobile-editor`（`build:mobile-editor && --cwd apps/mobile sync:web-dist && verify:mobile-editor`），同步 `packages/editor-host/dist` → `apps/mobile/assets/web-dist`（`7.00 MiB` 软线 / `8.50 MiB` 硬天花板，禁 `vendor-datepicker` / PWA 标记）。
- **Expo 原生插件 fail-closed**：`plugins/with-android-release-signing.js` 缺正式 keystore 默认抛 `GradleException` 拒绝签名；`network_security_config` 默认 HTTPS-only 禁通配明文；改动插件后必跑 `bun run verify:native-plugins`（14 份内存产物 + Swift `try?` 单调白名单），prebuild 后跑 `bun run --cwd apps/mobile verify:android-security`。
- **`local_only` 能力矩阵**：7 项远程受限能力收敛于 `src/shell/local-vault-flag.ts` 与 `src/shell/local-only-capability-ui.ts`，由 `src/shell/__tests__/local-only-capability-matrix.test.ts` 守护（遇限弹友好 toast 并引导 `/connect`，禁直接抛 401）。
- **字段对等与国际化和测试**：`@inkade/core/parity`（`ENTITY_FIELD_MATRIX`）仅测试可读（见 `src/api/__tests__/first-bind-parity.pbt.test.ts`），严禁生产代码值导入；所有文案走 `@inkade/i18n`；单测 `bun run --cwd apps/mobile test`。
- **架构指针**：见 [docs/MOBILE-ARCHITECTURE.md](../../docs/MOBILE-ARCHITECTURE.md) 与 [docs/MOBILE-NATIVE-ARCHITECTURE-PLAN.md](../../docs/MOBILE-NATIVE-ARCHITECTURE-PLAN.md)。

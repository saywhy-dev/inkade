/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment:
        "Prevent circular dependency graphs across packages and apps (keeps layering deterministic and avoids init-order bugs).",
      from: {
        path: "^(packages|apps)/",
        pathNot: "\\.(test|spec)\\.(ts|tsx|js|mjs|cjs)$",
      },
      to: {
        circular: true,
        viaOnly: {
          dependencyTypesNot: ["type-only"],
        },
      },
    },
    {
      name: "no-packages-import-apps",
      severity: "error",
      comment:
        "AGENTS.md Package Dependency Direction: packages/* must never import from apps/*.",
      from: {
        path: "^packages/",
      },
      to: {
        path: "^apps/",
      },
    },
    {
      name: "validators-server-only",
      severity: "error",
      comment:
        "@inkade/core/validators is server/test-only: every non-server workspace (all packages except core/db, and every client app including apps/mobile/app/**) must never import Zod query coercion schemas.",
      from: {
        path: "^(?:packages/(?!core/|db/)[^/]+/src|apps/(?!server/)[^/]+/(?:src|app))/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: [
          "^@inkade/core/validators(?:/|$)",
          "(?:^|/)packages/core/src/validators/",
          "^node_modules/@inkade/core/src/validators/",
        ],
      },
    },
    {
      name: "core-and-i18n-zero-internal-deps",
      severity: "error",
      comment:
        "AGENTS.md: packages/core and packages/i18n must have zero internal workspace dependencies and zero Node/Bun IO in production source.",
      from: {
        path: "^packages/(core|i18n)/src/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: "^(packages/(?!core/|i18n/)|apps/)",
      },
    },
    {
      name: "core-zero-cross-package-i18n",
      severity: "error",
      comment: "packages/core must not depend on packages/i18n and vice versa.",
      from: {
        path: "^packages/core/src/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: "^packages/i18n/",
      },
    },
    {
      name: "i18n-zero-cross-package-core",
      severity: "error",
      comment: "packages/i18n must not depend on packages/core.",
      from: {
        path: "^packages/i18n/src/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: "^packages/core/",
      },
    },
    {
      name: "ui-pure-of-domain-and-router",
      severity: "error",
      comment:
        "AGENTS.md: @inkade/ui must stay pure (only @inkade/i18n internally; never import core, db, sdk, editor, ade-kit, or @tanstack/react-router).",
      from: {
        path: "^packages/ui/src/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: [
          "^packages/(core|db|sdk|editor|ade-kit|cli|clipper-core)/",
          "^apps/",
          "^@tanstack/react-router(/|$)",
          "node_modules/@tanstack/react-router",
        ],
      },
    },
    {
      name: "ui-primitives-stay-lean",
      severity: "error",
      comment:
        "AGENTS.md Control UI Layer: packages/ui/src/primitives must stay lightweight for clipper/thin hosts and never import heavy adapters (CodeDiff, Resizable, Timeline).",
      from: {
        path: "^packages/ui/src/primitives/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: "^packages/ui/src/control-ui/adapters/inkade-(code-diff|resizable|timeline)",
      },
    },
    {
      name: "server-routes-and-mcp-no-drizzle",
      severity: "error",
      comment:
        "AGENTS.md Rule #4: apps/server/src/routes/** and apps/server/src/mcp/** are transport only and must never import drizzle-orm or raw @inkade/db schema tables; persistence goes through CommandPipeline / typed services and @inkade/db repository ports.",
      from: {
        path: "^apps/server/src/(routes|mcp)/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: [
          "^drizzle-orm(/|$)",
          "node_modules/drizzle-orm",
          "^packages/db/src/schema/",
        ],
      },
    },
    {
      name: "no-cross-app-imports",
      severity: "error",
      comment:
        "apps/web may consume the apps/desktop bridge, but must never import server, clipper, or mobile sources.",
      from: {
        path: "^apps/web/src/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: "^apps/(server|clipper|mobile)/",
      },
    },
    {
      name: "no-non-web-cross-app-imports",
      severity: "error",
      comment:
        "Non-web apps must stay decoupled from every other app; only apps/web is allowed to consume the apps/desktop bridge.",
      from: {
        path: "^apps/(server|clipper|desktop|mobile)/(?:src|app)/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: "^apps/(?!$1/)",
      },
    },
    {
      name: "no-runtime-axe-import",
      severity: "error",
      comment:
        "MPL-2.0 isolation guardrail: axe-core and @axe-core/playwright are E2E-only tools and must never be imported from packages/* or apps/*.",
      from: {
        path: "^(packages|apps)/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: [
          "^@axe-core/playwright(/|$)",
          "^axe-core(/|$)",
          "node_modules/@axe-core/playwright",
          "node_modules/axe-core",
        ],
      },
    },
    {
      name: "editor-dag-markdown-boundary",
      severity: "error",
      comment:
        "Unidirectional @inkade/editor DAG (markdown -> core -> render -> composer -> article): markdown layer must not import higher layers.",
      from: {
        path: "^packages/editor/src/markdown/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: "^packages/editor/src/(core|render|composer|article)/",
      },
    },
    {
      name: "editor-dag-core-boundary",
      severity: "error",
      comment:
        "Unidirectional @inkade/editor DAG: core layer must not import render, composer, or article layers.",
      from: {
        path: "^packages/editor/src/core/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: "^packages/editor/src/(render|composer|article)/",
      },
    },
    {
      name: "editor-dag-render-boundary",
      severity: "error",
      comment:
        "Unidirectional @inkade/editor DAG: render layer must not import composer or article layers.",
      from: {
        path: "^packages/editor/src/render/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: "^packages/editor/src/(composer|article)/",
      },
    },
    {
      name: "editor-dag-composer-boundary",
      severity: "error",
      comment:
        "Unidirectional @inkade/editor DAG: composer layer must not import article layer.",
      from: {
        path: "^packages/editor/src/composer/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: "^packages/editor/src/article/",
      },
    },
    {
      name: "editor-dag-task-embed-boundary",
      severity: "error",
      comment:
        "Unidirectional @inkade/editor DAG (Slice 3.4b): task-embed is a leaf spec depending only on core and must not import article, outline, reader, composer, render, or template.",
      from: {
        path: "^packages/editor/src/task-embed/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: "^packages/editor/src/(article|outline|reader|composer|render|template)/",
      },
    },
    {
      name: "editor-dag-reader-boundary",
      severity: "error",
      comment:
        "Unidirectional @inkade/editor DAG (Slice 3.4b): reader may use task-embed/render/core/markdown, but must not import article, outline, or composer.",
      from: {
        path: "^packages/editor/src/reader/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: "^packages/editor/src/(article|outline|composer)/",
      },
    },
    {
      name: "editor-dag-outline-boundary",
      severity: "error",
      comment:
        "Unidirectional @inkade/editor DAG (Slice 3.4b): outline must not reverse-import article or reader.",
      from: {
        path: "^packages/editor/src/outline/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: "^packages/editor/src/(article|reader)/",
      },
    },
    {
      name: "ui-dag-lib-boundary",
      severity: "error",
      comment:
        "Unidirectional @inkade/ui DAG (Slice 3.4b): lib must not import icons, control-ui, primitives, composites, or appearance.",
      from: {
        path: "^packages/ui/src/lib/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: "^packages/ui/src/(icons|control-ui|primitives|composites|appearance)/",
      },
    },
    {
      name: "ui-dag-icons-boundary",
      severity: "error",
      comment:
        "Unidirectional @inkade/ui DAG (Slice 3.4b): icons must not import control-ui, primitives, composites, or appearance.",
      from: {
        path: "^packages/ui/src/icons/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: "^packages/ui/src/(control-ui|primitives|composites|appearance)/",
      },
    },
    {
      name: "editor-extensions-no-node-views",
      severity: "error",
      comment:
        "packages/editor/src/article/extensions/index.ts must not reverse-export article/node-views/*.",
      from: {
        path: "^packages/editor/src/article/extensions/index\\.ts$",
      },
      to: {
        path: "^packages/editor/src/article/node-views/",
      },
    },
    {
      name: "editor-host-layer-purity",
      severity: "error",
      comment:
        "packages/editor-host must stay host-neutral: never import apps/*, @inkade/sdk, @inkade/db, @inkade/sync-engine, or drizzle-orm.",
      from: {
        path: "^packages/editor-host/src/",
      },
      to: {
        path: [
          "^apps/",
          "^packages/sdk/",
          "^packages/db/",
          "^packages/sync-engine/",
          "^drizzle-orm(/|$)",
          "node_modules/drizzle-orm",
        ],
      },
    },
    {
      name: "sdk-controllers-zero-dom-and-native",
      severity: "error",
      comment:
        "@inkade/sdk headless controllers must stay zero-DOM, zero-React-Native, and free of heavyweight storage/compression/browser libraries.",
      from: {
        path: "^packages/sdk/src/controllers/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: [
          "^apps/",
          "^packages/(ui|editor|db|i18n|cli|ade-kit|clipper-core)/",
          "^packages/sdk/src/(?:react|offline)",
          "^packages/sync-engine/src/browser",
          "(?:^|node_modules/)(?:@journeyapps/wa-sqlite|react-native|react-native-webview|expo-[^/]+|dexie|fflate|minisearch|yjs|idb|lib0|react|react-dom|@tanstack/react-query|jsdom|linkedom)(?:/|$)",
        ],
      },
    },
    {
      name: "client-runtime-controllers-zero-dom-and-native",
      severity: "error",
      comment:
        "@inkade/client-runtime headless controllers must stay zero-DOM, zero-React-Native, and free of heavyweight storage/compression/browser libraries.",
      from: {
        path: "^packages/client-runtime/src/controllers/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: [
          "^apps/",
          "^packages/(ui|editor|db|i18n|cli|ade-kit|clipper-core)/",
          "^packages/client-runtime/src/index\\.ts$",
          "^packages/client-runtime/src/(?:sync|replica|queries|mutations|sync-provider|realtime|session-capabilities|preferences-sync)",
          "^packages/sdk/src/(?:react|offline)",
          "^packages/sync-engine/src/browser",
          "(?:^|node_modules/)(?:@journeyapps/wa-sqlite|react-native|react-native-webview|expo-[^/]+|dexie|fflate|minisearch|yjs|idb|lib0|react|react-dom|@tanstack/react-query|jsdom|linkedom)(?:/|$)",
        ],
      },
    },
    {
      name: "sync-engine-layer-purity",
      severity: "error",
      comment:
        "@inkade/sync-engine must stay platform-neutral and never import UI, Editor, DB, or apps/*.",
      from: {
        path: "^packages/sync-engine/src/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: [
          "^packages/(ui|editor|db|i18n|cli|ade-kit|clipper-core)/",
          "^apps/",
          "node_modules/drizzle-orm(?:/|$)",
        ],
      },
    },
    {
      name: "sync-engine-root-and-sqlite-no-dexie-or-minisearch",
      severity: "error",
      comment:
        "@inkade/sync-engine root (./) and ./sqlite-adapter must stay zero-DOM/zero-WASM/zero-browser (no @journeyapps/wa-sqlite, browser/*, dexie, or minisearch) so React Native can load them directly.",
      from: {
        path: "^packages/sync-engine/src/(index\\.ts|core/|sqlite-adapter\\.ts|sqlite/)",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: [
          "node_modules/(?:@journeyapps/wa-sqlite|dexie|minisearch)(?:/|$)",
          "^packages/sync-engine/src/browser",
        ],
      },
    },
    {
      name: "sync-engine-core-no-zod",
      severity: "error",
      comment:
        "Slice 2.2b: packages/sync-engine/src/core production sources must never import zod (including type-only imports).",
      from: {
        path: "^packages/sync-engine/src/core/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: [
          "^zod(?:/|$)",
          "node_modules/zod(?:/|$)",
        ],
      },
    },
    {
      name: "sync-engine-core-no-core-root-value-import",
      severity: "error",
      comment:
        "Slice 2.2b: packages/sync-engine/src/core production sources must not value-import @inkade/core's root barrel (type-only root imports remain allowed), except the 10 verified adapter files matching pure-boundary.test.ts.",
      from: {
        path: "^packages/sync-engine/src/core/",
        pathNot:
          "(?:\\.(test|spec)\\.(ts|tsx)$|^packages/sync-engine/src/core/(?:sdk-transport|memory-query-evaluator|conflict-duplicate-projection|conflict-resolution-helpers|engine-baselines|engine-conflict-resolver|engine-helpers|rebase-merge|rebase-replica|rebase)\\.ts$)",
      },
      to: {
        path: "^packages/core/src/index\\.ts$",
        dependencyTypesNot: ["type-only"],
      },
    },
    {
      name: "sync-engine-worker-no-core-dom-barrel",
      severity: "error",
      comment:
        "Browser/Worker bundles must not import @inkade/core's root barrel: Vite dev resolves its DOM-only markdown dependencies into Web Workers, where document is undefined.",
      from: {
        path: "^packages/sync-engine/src/(browser\\.ts|browser/)",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: "^packages/core/src/index\\.ts$",
        dependencyTypesNot: ["type-only"],
      },
    },
    {
      name: "sdk-and-clipper-core-no-core-root-value-import",
      severity: "error",
      comment:
        "@inkade/sdk and @inkade/clipper-core production sources must not value-import @inkade/core's root barrel (prevents leaking Zod, remark/unified, yaml, chrono-node, rrule-temporal, and gpt-tokenizer into client/clipper bundles). Use @inkade/core/pure, @inkade/core/contracts, @inkade/core/protocol-lite, @inkade/core/worker-safe, or @inkade/core/clipper-lite (type-only root imports remain allowed).",
      from: {
        path: "^packages/(?:sdk|client-runtime|clipper-core)/src/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: "^packages/core/src/index\\.ts$",
        dependencyTypesNot: ["type-only"],
      },
    },
    {
      name: "clipper-runtime-no-core-root-or-zod",
      severity: "error",
      comment:
        "Clipper runtime (background/core/shared) must never value-import @inkade/core's root barrel or import zod. Use @inkade/core/pure, @inkade/core/clipper-lite, @inkade/core/protocol-lite, or @inkade/core/worker-safe (type-only root imports remain allowed).",
      from: {
        path: "^apps/clipper/src/(?:background|core|shared)/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: [
          "^packages/core/src/index\\.ts$",
          "^zod(?:/|$)",
          "node_modules/zod(?:/|$)",
        ],
        dependencyTypesNot: ["type-only"],
      },
    },
    {
      name: "clipper-runtime-no-zod",
      severity: "error",
      comment:
        "Clipper runtime (background/core/shared) must not import zod even as a type-only import.",
      from: {
        path: "^apps/clipper/src/(?:background|core|shared)/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: [
          "^zod(?:/|$)",
          "node_modules/zod(?:/|$)",
        ],
      },
    },
    {
      name: "editor-host-and-editor-no-core-root-value-import",
      severity: "error",
      comment:
        "@inkade/editor-host and @inkade/editor production sources must not value-import @inkade/core's root barrel (prevents leaking Zod, chrono-node, rrule-temporal, temporal-polyfill, gpt-tokenizer, and node-diff3 into the mobile editor bundle). Use @inkade/core/pure or @inkade/core/editor-lite (type-only root imports remain allowed).",
      from: {
        path: "^packages/(?:editor-host|editor)/src/",
        pathNot: "(?:\\.(test|spec)\\.(ts|tsx)$|/test-utils/)",
      },
      to: {
        path: "^packages/core/src/index\\.ts$",
        dependencyTypesNot: ["type-only"],
      },
    },
    {
      name: "editor-host-and-editor-no-zod",
      severity: "error",
      comment:
        "@inkade/editor-host and @inkade/editor production sources must not import zod even as a type-only import.",
      from: {
        path: "^packages/(?:editor-host|editor)/src/",
        pathNot: "(?:\\.(test|spec)\\.(ts|tsx)$|/test-utils/)",
      },
      to: {
        path: [
          "^zod(?:/|$)",
          "node_modules/zod(?:/|$)",
        ],
      },
    },
    {
      name: "web-features-no-kanban-or-tsx-util-cross-import",
      severity: "error",
      comment:
        "Web features must not reach into kanban internals (except OutlineKanbanBoard.tsx) or cross-import another feature's lowercase *.tsx helpers (move shared UI helpers into features/shared/ or features/shell/).",
      from: {
        path: "^apps/web/src/features/([^/]+)/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: [
          "^apps/web/src/features/kanban/(?!OutlineKanbanBoard\\.tsx$)",
          "^apps/web/src/features/(?!shared/|shell/useDocumentSplitAndPromote\\.tsx$)[^/]+/(?:[a-z][^/]*|[^/]+/[a-z][^/]*)\\.tsx$",
        ],
        pathNot: "^apps/web/src/features/$1/",
      },
    },
    {
      name: "server-services-no-codec-libs",
      severity: "error",
      comment:
        "apps/server/src/services/** must consume normalized domain codecs from apps/server/src/lib/* instead of importing docx/linkedom/shiki/remark/rehype/yaml libraries directly.",
      from: {
        path: "^apps/server/src/services/",
        pathNot: "\\.(test|spec)\\.ts$",
      },
      to: {
        path: "node_modules/(?:docx|fast-xml-parser|linkedom|shiki|unified|remark-[^/]+|rehype-[^/]+|mdast-util-to-string|yaml)(?:/|$)",
      },
    },
    {
      name: "server-codec-libs-no-reverse-coupling",
      severity: "error",
      comment:
        "Pure codec modules under apps/server/src/lib/* must not import @inkade/db, services/, or routes/.",
      from: {
        path: "^apps/server/src/lib/(?:docx|garden-export|safe-unzip|clip-html-parser|wikilink-ast)(?:/|\\.ts$)",
        pathNot: "\\.(test|spec)\\.ts$",
      },
      to: {
        path: ["^packages/db/", "^apps/server/src/(?:services|routes)/"],
      },
    },
    {
      name: "mobile-data-layer-no-ui-or-app",
      severity: "error",
      comment:
        "Mobile data/storage/api/store layers must stay decoupled from Expo Router routes, UI components, editor views, and feature screens.",
      from: {
        path: "^apps/mobile/src/(?:storage|api|store)/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: [
          "^apps/mobile/app/",
          "^apps/mobile/src/(?:components|editor|features)/",
        ],
      },
    },
    {
      name: "mobile-primitives-no-features-or-app",
      severity: "error",
      comment:
        "Mobile shared UI primitives and theme tokens must not reverse-import feature slices or Expo Router route files.",
      from: {
        path: "^apps/mobile/src/(?:components|theme)/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: [
          "^apps/mobile/app/",
          "^apps/mobile/src/features/",
        ],
      },
    },
    {
      name: "mobile-app-routes-no-direct-sqlite-store",
      severity: "error",
      comment:
        "Expo Router screen shells under apps/mobile/app/ must access sync storage through apps/mobile/src/api or feature hooks rather than importing sync-sqlite-store directly.",
      from: {
        path: "^apps/mobile/app/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: "^apps/mobile/src/storage/sync-sqlite-store\\.ts$",
      },
    },
    {
      name: "apps-sync-via-runtime-coordinator",
      severity: "error",
      comment:
        "Web and Mobile production code must wire ObjectReplicaController through SyncRuntimeCoordinator rather than importing object-replica.ts directly.",
      from: {
        path: "^apps/(?:web|mobile)/(?:src|app)/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: [
          "^packages/client-runtime/src/controllers/object-replica\\.ts$",
          "^packages/sdk/src/controllers/object-replica\\.ts$",
        ],
      },
    },
    {
      name: "sdk-no-sync-engine",
      severity: "error",
      comment:
        "V5 DAG (Slice 3.1b): @inkade/sdk (L2) is pure HTTP/embed/thin-provider and must never depend on @inkade/sync-engine; offline sync/replica/coordinator runtime lives in @inkade/client-runtime (L2.5).",
      from: {
        path: "^packages/sdk/",
      },
      to: {
        path: [
          "^packages/sync-engine/",
          "^@inkade/sync-engine(?:/|$)",
        ],
      },
    },
    {
      name: "migration-core-only-core",
      severity: "error",
      comment:
        "V5 DAG (L1.5): @inkade/migration-core may only depend on @inkade/core (forbids sync-engine, db, sdk, client-runtime, ui, editor, and apps/*).",
      from: {
        path: "^packages/migration-core/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: [
          "^packages/(?!core/|migration-core/)",
          "^apps/",
          "^@inkade/(?!core(?:/|$)|migration-core(?:/|$))",
          "node_modules/drizzle-orm(?:/|$)",
        ],
      },
    },
    {
      name: "client-runtime-layer-purity",
      severity: "error",
      comment:
        "V5 DAG (L2.5): @inkade/client-runtime may only depend on @inkade/core, @inkade/sync-engine, and @inkade/sdk (forbids db, ui, editor, editor-host, and apps/*).",
      from: {
        path: "^packages/client-runtime/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: [
          "^packages/(?!core/|sync-engine/|sdk/|client-runtime/)",
          "^apps/",
          "^@inkade/(?!core(?:/|$)|sync-engine(?:/|$)|sdk(?:/|$)|client-runtime(?:/|$))",
          "node_modules/drizzle-orm(?:/|$)",
        ],
      },
    },
    {
      name: "non-client-layers-no-client-runtime",
      severity: "error",
      comment:
        "V5 DAG (L2.5): only apps/web and apps/mobile may import @inkade/client-runtime; all other packages and apps/server, apps/desktop, apps/clipper must not import it.",
      from: {
        path: "^(?:packages/(?!client-runtime/)|apps/(?:server|desktop|clipper)/)",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: [
          "^packages/client-runtime/",
          "^@inkade/client-runtime(?:/|$)",
        ],
      },
    },
    {
      name: "desktop-no-sdk-sync-engine-or-client-runtime",
      severity: "error",
      comment:
        "V5 DAG (L4): apps/desktop must not depend on @inkade/sdk, @inkade/sync-engine, or @inkade/client-runtime.",
      from: {
        path: "^apps/desktop/",
        pathNot: "\\.(test|spec)\\.(ts|tsx)$",
      },
      to: {
        path: [
          "^packages/(?:sdk|sync-engine|client-runtime)/",
          "^@inkade/(?:sdk|sync-engine|client-runtime)(?:/|$)",
        ],
      },
    },
    {
      name: "parity-test-only",
      severity: "error",
      comment:
        "@inkade/core/parity is test-only: production sources under packages/* (except packages/core/src/contracts/parity/) and apps/* must never value-import the Entity Field Parity Matrix.",
      from: {
        path: "^(?:packages/(?!core/src/contracts/parity/)|apps/)",
        pathNot:
          "(?:\\.(?:test|spec)\\.|(?:^|/)__tests__/|(?:^|/)src/test/|test-helpers)",
      },
      to: {
        path: [
          "^@inkade/core/parity(?:/|$)",
          "(?:^|/)packages/core/src/contracts/parity/",
          "^node_modules/@inkade/core/src/contracts/parity/",
        ],
        dependencyTypesNot: ["type-only"],
      },
    },
  ],
  options: {
    doNotFollow: {
      path: [
        "node_modules",
        "\\.expo",
        "src-tauri",
      ],
    },
    exclude: {
      path: [
        "^(packages|apps)/[^/]+/(dist|build|\\.expo|\\.expo-export|src-tauri|drizzle|android|ios)(/|$)",
        "^apps/mobile/assets/web-dist(/|$)",
        "^apps/mobile/modules/[^/]+/(android|ios)/build(/|$)",
        "^dist(/|$)",
      ],
    },
    tsPreCompilationDeps: "specify",
    tsConfig: {
      fileName: "tsconfig.base.json",
    },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
      mainFields: ["module", "main", "types", "typings"],
    },
    reporterOptions: {
      text: {
        highlightFocused: true,
      },
    },
  },
};

import tsParser from "@typescript-eslint/parser";
import boundaries from "eslint-plugin-boundaries";
import i18nextPlugin from "eslint-plugin-i18next";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";
import { inkadeArchitecturePlugin } from "./scripts/eslint-plugins/architecture/index.ts";
import { inkadeI18nPlugin } from "./scripts/eslint-plugins/i18n.ts";

const WORKSPACE_TS_FILES = [
  "packages/**/*.{ts,tsx,mts,cts}",
  "apps/**/*.{ts,tsx,mts,cts}",
];

const ALL_TYPECHECKED_TS_FILES = [
  ...WORKSPACE_TS_FILES,
  "scripts/**/*.{ts,tsx,mts,cts}",
  "e2e/**/*.{ts,tsx,mts,cts}",
];

const TEST_CODE_IGNORES = [
  "**/*.test.{ts,tsx,mts,cts}",
  "**/*.spec.{ts,tsx,mts,cts}",
  "**/__tests__/**",
  "**/src/test/**",
  "**/test-utils/**",
  "**/test-helpers/**",
  "**/test-helpers.*",
  "**/fixtures/**",
];

const DECLARATIVE_DATA_IGNORES = [
  "**/locales/**",
  "**/SiteBrandIcons.tsx",
  "**/BrandIcons.tsx",
];

const UI_I18N_FILES = [
  "packages/ui/src/**/*.{ts,tsx}",
  "packages/editor/src/**/*.{ts,tsx}",
  "packages/editor-host/src/**/*.{ts,tsx}",
  "apps/web/src/**/*.{ts,tsx}",
  "apps/clipper/src/**/*.{ts,tsx}",
  "apps/desktop/src/**/*.{ts,tsx}",
  "apps/mobile/app/**/*.{ts,tsx}",
  "apps/mobile/src/**/*.{ts,tsx}",
];

const THIRD_PARTY_MODULES = [
  "!@inkade/*",
  "!@inkade/*/*",
  "!node:*",
  "!bun:*",
];

const MOBILE_RESTRICTED_IMPORTS = [
  {
    name: "@inkade/client-runtime/controllers",
    importNames: ["ObjectReplicaController"],
    allowTypeImports: true,
    message:
      "Mobile production code must obtain ObjectReplicaController through createSyncRuntimeCoordinator / SyncRuntimeCoordinator instead of importing ObjectReplicaController directly.",
  },
  {
    name: "@inkade/sdk",
    importNames: ["ObjectReplicaController"],
    allowTypeImports: true,
    message:
      "Mobile production code must obtain ObjectReplicaController through createSyncRuntimeCoordinator / SyncRuntimeCoordinator instead of importing ObjectReplicaController directly.",
  },
  {
    name: "expo-router",
    importNames: ["router"],
    message: "Use useRouter() from the mounted navigation tree. Activity recreation can detach the global router.",
  },
];

export default [
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.turbo/**",
      "**/.expo/**",
      "**/.expo-export/**",
      "**/src-tauri/**",
      "**/drizzle/**",
      "apps/mobile/android/**",
      "apps/mobile/ios/**",
      "apps/mobile/assets/web-dist/**",
      "apps/mobile/modules/*/android/build/**",
      "apps/mobile/modules/*/ios/build/**",
      "packages/i18n/src/locales/**",
    ],
  },
  {
    files: ["**/*.{ts,tsx,mts,cts,js,mjs,cjs}"],
    linterOptions: {
      reportUnusedDisableDirectives: "error",
    },
    rules: {
      "no-eval": "error",
      "no-implied-eval": "error",
      eqeqeq: ["error", "always", { null: "ignore" }],
    },
  },
  ...tseslint.configs.recommendedTypeChecked.map((cfg) => ({
    ...cfg,
    files: ALL_TYPECHECKED_TS_FILES,
  })),
  {
    files: WORKSPACE_TS_FILES,
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ["packages/db/drizzle.config.ts", "apps/server/src/verify-e2e.ts"],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      "react-hooks": reactHooks,
      boundaries,
      "inkade-arch": inkadeArchitecturePlugin,
    },
    settings: {
      "boundaries/elements": [
        { type: "core", pattern: "packages/core/src/**" },
        { type: "i18n", pattern: "packages/i18n/src/**" },
        { type: "clipper-core", pattern: "packages/clipper-core/src/**" },
        { type: "db", pattern: "packages/db/**" },
        { type: "sdk", pattern: "packages/sdk/src/**" },
        { type: "sync-engine", pattern: "packages/sync-engine/src/**" },
        { type: "migration-core", pattern: "packages/migration-core/**" },
        { type: "client-runtime", pattern: "packages/client-runtime/**" },
        { type: "ade-kit", pattern: "packages/ade-kit/src/**" },
        { type: "cli", pattern: "packages/cli/src/**" },
        { type: "ui", pattern: "packages/ui/src/**" },
        { type: "editor", pattern: "packages/editor/src/**" },
        { type: "editor-host", pattern: "packages/editor-host/**" },
        { type: "server-routes", pattern: "apps/server/src/routes/**" },
        { type: "server-mcp", pattern: "apps/server/src/mcp/**" },
        { type: "server-services", pattern: "apps/server/src/services/**" },
        { type: "server-auth", pattern: "apps/server/src/auth/**" },
        { type: "server-realtime", pattern: "apps/server/src/realtime/**" },
        { type: "server-app", pattern: "apps/server/src/**" },
        { type: "web", pattern: "apps/web/**" },
        { type: "clipper", pattern: "apps/clipper/**" },
        { type: "desktop", pattern: "apps/desktop/**" },
        { type: "mobile", pattern: "apps/mobile/**" },
      ],
      "boundaries/files": [
        { pattern: "**/*.test.{ts,tsx}", category: "test" },
        { pattern: "apps/server/src/test/**/*.{ts,tsx}", category: "test" },
      ],
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        {
          considerDefaultExhaustiveForUnions: true,
          allowDefaultCaseForExhaustiveSwitch: true,
          requireDefaultForNonUnion: false,
        },
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      "@typescript-eslint/ban-ts-comment": [
        "error",
        {
          "ts-ignore": true,
          "ts-nocheck": true,
          "ts-expect-error": "allow-with-description",
          minimumDescriptionLength: 8,
        },
      ],
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
      "inkade-arch/no-reexport-shim": "error",
      "inkade-arch/no-canvas-width-on-split": "error",
      "inkade-arch/no-ad-hoc-pane-header": "error",
      "inkade-arch/no-raw-media-breakpoints": "error",
      "inkade-arch/no-segmented-data-checked": "error",
      "inkade-arch/no-unstable-react-table-data": "error",
      "inkade-arch/no-unhandled-mutate-async": "error",
      "inkade-arch/no-native-form-controls": "error",
      "inkade-arch/no-runtime-in-types-file": "error",
      "inkade-arch/no-http-path-in-db": "error",
      "inkade-arch/require-zod-route-params": "error",
      "inkade-arch/no-inline-route-zod-schema": "error",
      "inkade-arch/no-sdk-handwritten-request-dto": "error",
      "inkade-arch/no-direct-icon-library-import": "error",
      "inkade-arch/no-render-ref-write": "error",
      "inkade-arch/no-raw-sentinel-literals": "error",
      "inkade-arch/no-raw-storage-or-undo": "error",
      "inkade-arch/no-inline-iso-slice": "error",
      "inkade-arch/no-inline-debounce-callback": "error",
      "inkade-arch/no-raw-clipper-keys": "error",
      "inkade-arch/no-silent-catch": "error",
      "inkade-arch/no-deep-ternary": "error",
      "inkade-arch/no-memory-pagination": [
        "error",
        { legacyAllowlist: ["apps/server/src/services/inbox-feed-service.ts"] },
      ],
      "inkade-arch/no-raw-toast-manager": "error",
      "inkade-arch/no-raw-icon-button-or-dashed-empty": "error",
      "inkade-arch/no-bare-task-textarea": "error",
      "inkade-arch/no-unsafe-text-destructive": "error",
      "inkade-arch/no-flow-occupying-hover-opacity": "error",
      "inkade-arch/no-raw-tailwind-palette": "error",
      "inkade-arch/no-adhoc-keydown-overlay-guard": "error",
      "inkade-arch/no-raw-mobile-palette-tokens": "error",
      "inkade-arch/no-raw-mobile-primitives": "error",
      "inkade-arch/no-mobile-negative-row-margin": "error",
      "inkade-arch/no-mobile-hardcoded-hex": "error",
      "inkade-arch/no-mobile-hardcoded-rgba": "error",
      "inkade-arch/no-app-n-plus-one-search": "error",
      "inkade-arch/no-mobile-hot-path-secure-token": "error",
      "inkade-arch/no-router-react-lazy": "error",
      "inkade-arch/no-as-never": "error",
      "inkade-arch/no-constant-true-type-predicate": "error",
      // Registered here during W5-A2; flip to "error" per migrated package batch in W5-B and globally in W5-C.
      "inkade-arch/no-domain-literal": "off",
      "boundaries/dependencies": [
        "error",
        {
          default: "disallow",
          checkAllOrigins: true,
          policies: [
            // Self-imports within the same element
            {
              from: { element: { type: "*" } },
              allow: { to: { element: { type: "{{from.element.type}}" } } },
            },
            // Third-party packages (non-@inkade, non-node/bun IO) allowed everywhere
            {
              from: { element: { type: "*" } },
              allow: {
                to: {
                  module: {
                    origin: "external",
                    source: THIRD_PARTY_MODULES,
                  },
                },
              },
            },
            // Node/Bun built-ins allowed in IO-capable layers and in all test files
            {
              from: {
                element: {
                  types: [
                    "db",
                    "sdk",
                    "ade-kit",
                    "cli",
                    "server-routes",
                    "server-mcp",
                    "server-services",
                    "server-auth",
                    "server-realtime",
                    "server-app",
                    "web",
                    "clipper",
                    "desktop",
                    "mobile",
                    "editor-host",
                  ],
                },
              },
              allow: { to: { module: { origin: ["core", "external"], source: ["node:*", "bun:*"] } } },
            },
            {
              from: { file: { categories: ["test"] } },
              allow: { to: { module: { origin: ["core", "external"], source: ["node:*", "bun:*"] } } },
            },
            // Package dependency direction per AGENTS.md:
            // core & i18n -> zero internal deps
            {
              from: { element: { type: "clipper-core" } },
              allow: { to: { module: { origin: "external", source: ["@inkade/core"] } } },
            },
            {
              from: { element: { type: "db" } },
              allow: { to: { module: { origin: "external", source: ["@inkade/core"] } } },
            },
            {
              from: { element: { type: "sdk" } },
              allow: {
                to: {
                  module: {
                    origin: "external",
                    source: ["@inkade/core"],
                  },
                },
              },
            },
            {
              from: { element: { type: "sync-engine" } },
              allow: {
                to: {
                  module: {
                    origin: "external",
                    source: ["@inkade/core"],
                  },
                },
              },
            },
            {
              from: { element: { type: "sync-engine" }, file: { categories: ["test"] } },
              allow: {
                to: {
                  module: {
                    origin: "external",
                    source: ["@inkade/sdk", "@inkade/sdk/*"],
                  },
                },
              },
            },
            {
              from: { element: { type: "migration-core" } },
              allow: {
                to: {
                  module: {
                    origin: "external",
                    source: ["@inkade/core", "@inkade/core/*"],
                  },
                },
              },
            },
            {
              from: { element: { type: "client-runtime" } },
              allow: {
                to: {
                  module: {
                    origin: "external",
                    source: [
                      "@inkade/core",
                      "@inkade/core/*",
                      "@inkade/sync-engine",
                      "@inkade/sync-engine/*",
                      "@inkade/sdk",
                      "@inkade/sdk/*",
                    ],
                  },
                },
              },
            },
            {
              from: { element: { type: "ade-kit" } },
              allow: {
                to: { module: { origin: "external", source: ["@inkade/core", "@inkade/sdk", "@inkade/sdk/*"] } },
              },
            },
            {
              from: { element: { type: "cli" } },
              allow: {
                to: {
                  module: {
                    origin: "external",
                    source: ["@inkade/core", "@inkade/sdk", "@inkade/sdk/*", "@inkade/ade-kit"],
                  },
                },
              },
            },
            {
              from: { element: { type: "ui" } },
              allow: {
                to: {
                  module: {
                    origin: "external",
                    source: ["@inkade/i18n"],
                  },
                },
              },
            },
            {
              from: { element: { type: "editor" } },
              allow: {
                to: {
                  module: {
                    origin: "external",
                    source: ["@inkade/core", "@inkade/i18n", "@inkade/ui", "@inkade/ui/*"],
                  },
                },
              },
            },
            {
              from: { element: { type: "editor-host" } },
              allow: {
                to: {
                  module: {
                    origin: "external",
                    source: [
                      "@inkade/core",
                      "@inkade/editor",
                      "@inkade/editor/*",
                      "@inkade/ui",
                      "@inkade/ui/*",
                      "@inkade/i18n",
                      "@inkade/i18n/*",
                    ],
                  },
                },
              },
            },
            // Server layers and package dependencies
            {
              from: {
                element: {
                  types: [
                    "server-routes",
                    "server-mcp",
                    "server-services",
                    "server-auth",
                    "server-realtime",
                    "server-app",
                  ],
                },
              },
              allow: {
                to: {
                  module: {
                    origin: "external",
                    source: ["@inkade/core", "@inkade/db", "@inkade/clipper-core", "@inkade/clipper-core/*"],
                  },
                },
              },
            },
            {
              from: { element: { type: "server-app" } },
              allow: {
                to: {
                  element: {
                    types: [
                      "server-routes",
                      "server-mcp",
                      "server-services",
                      "server-auth",
                      "server-realtime",
                    ],
                  },
                },
              },
            },
            {
              from: { element: { type: "server-routes" } },
              allow: {
                to: {
                  element: {
                    types: ["server-services", "server-auth", "server-realtime", "server-app"],
                  },
                },
              },
            },
            {
              from: { element: { type: "server-mcp" } },
              allow: {
                to: {
                  element: {
                    types: ["server-services", "server-auth", "server-realtime", "server-app"],
                  },
                },
              },
            },
            {
              from: { element: { type: "server-services" } },
              allow: {
                to: {
                  element: {
                    types: ["server-auth", "server-realtime", "server-app"],
                  },
                },
              },
            },
            {
              from: { element: { type: "server-auth" } },
              allow: { to: { element: { types: ["server-app"] } } },
            },
            {
              from: { element: { type: "server-realtime" } },
              allow: { to: { element: { types: ["server-auth", "server-app"] } } },
            },
            {
              from: { element: { type: "server-app" }, file: { categories: ["test"] } },
              allow: {
                to: { module: { origin: "external", source: ["@inkade/sdk", "@inkade/sdk/*"] } },
              },
            },
            // App package dependencies
            {
              from: { element: { type: "web" } },
              allow: {
                to: {
                  module: {
                    origin: "external",
                    source: [
                      "@inkade/core",
                      "@inkade/desktop",
                      "@inkade/desktop/*",
                      "@inkade/i18n",
                      "@inkade/sdk",
                      "@inkade/sdk/*",
                      "@inkade/sync-engine",
                      "@inkade/sync-engine/*",
                      "@inkade/client-runtime",
                      "@inkade/client-runtime/*",
                      "@inkade/ade-kit",
                      "@inkade/ui",
                      "@inkade/ui/*",
                      "@inkade/editor",
                      "@inkade/editor/*",
                      "@inkade/editor-host",
                      "@inkade/editor-host/*",
                    ],
                  },
                },
              },
            },
            {
              from: { element: { type: "clipper" } },
              allow: {
                to: {
                  module: {
                    origin: "external",
                    source: [
                      "@inkade/core",
                      "@inkade/clipper-core",
                      "@inkade/clipper-core/*",
                      "@inkade/i18n",
                      "@inkade/sdk",
                      "@inkade/sdk/*",
                      "@inkade/sync-engine",
                      "@inkade/sync-engine/*",
                      "@inkade/ui",
                      "@inkade/ui/*",
                      "@inkade/editor/*",
                    ],
                  },
                },
              },
            },
            {
              from: { element: { type: "desktop" } },
              allow: {
                to: {
                  module: {
                    origin: "external",
                    source: [
                      "@inkade/core",
                      "@inkade/i18n",
                      "@inkade/migration-core",
                      "@inkade/sdk",
                      "@inkade/sdk/*",
                      "@inkade/sync-engine",
                      "@inkade/sync-engine/*",
                    ],
                  },
                },
              },
            },
            {
              from: { element: { type: "mobile" } },
              allow: {
                to: {
                  module: {
                    origin: "external",
                    source: [
                      "@inkade/core",
                      "@inkade/i18n",
                      "@inkade/migration-core",
                      "@inkade/sdk",
                      "@inkade/sdk/*",
                      "@inkade/sync-engine",
                      "@inkade/sync-engine/*",
                      "@inkade/client-runtime",
                      "@inkade/client-runtime/*",
                    ],
                  },
                },
              },
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      "apps/server/src/routes/**/*.{ts,tsx,mts,cts}",
      "apps/server/src/mcp/**/*.{ts,tsx,mts,cts}",
    ],
    ignores: ["**/*.test.ts", "**/*.test.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["drizzle-orm", "drizzle-orm/*"],
              message:
                "HTTP routes and MCP tool handlers are transport only: they must go through CommandPipeline / typed services, never import drizzle-orm directly. Add the query to a @inkade/db repository port instead.",
            },
            {
              group: [
                "@inkade/db/schema",
                "@inkade/db/schema/*",
                "**/db/src/schema",
                "**/db/src/schema/*",
              ],
              message:
                "HTTP routes and MCP tool handlers must not import raw @inkade/db schema tables. Transport code goes through CommandPipeline / typed services; persistence stays behind @inkade/db repository ports.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["apps/server/src/services/**/*.{ts,tsx,mts,cts}"],
    ignores: [
      "apps/server/src/services/index.ts",
      "apps/server/src/services/clipper-service.ts",
      "apps/server/src/services/create-services.ts",
      "apps/server/src/services/service-contracts.ts",
      "**/*.test.ts",
      "**/*.test.tsx",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["./clipper-service", "./clipper-service.*"],
              message:
                "Do not import SSRF or HTML helpers from clipper-service.ts; import from ../lib/ssrf-fetch.ts or ../lib/clip-html-parser.ts.",
            },
          ],
        },
      ],
    },
  },
  {
    files: UI_I18N_FILES,
    ignores: ["**/*.test.ts", "**/*.test.tsx"],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
    plugins: {
      i18next: i18nextPlugin,
      "inkade-i18n": inkadeI18nPlugin,
    },
    rules: {
      "i18next/no-literal-string": [
        "error",
        {
          mode: "jsx-text-only",
          "should-validate-template": true,
          "jsx-components": {
            exclude: ["Trans", "Kbd"],
          },
          words: {
            exclude: [
              "[0-9!-/:-@[-`{-~]+",
              "^[A-Z0-9_.-]+$",
              "^v$",
              "^Inkade$",
              "^MCP$",
              "^/mcp$",
              "^/dispatch$",
              "^\\.md$",
              "^mermaid$",
              "^⌘[A-Za-z.]$",
              "^G [A-Z]$",
              "^Esc$",
              "^[·—→…]+$",
            ],
          },
        },
      ],
      "inkade-i18n/no-hardcoded-ui-string": "error",
    },
  },
  {
    files: [
      "apps/web/src/**/*.test.{ts,tsx,mts,cts}",
      "apps/clipper/src/**/*.{ts,tsx,mts,cts}",
      "packages/editor-host/src/**/*.{ts,tsx,mts,cts}",
    ],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@inkade/editor",
              allowTypeImports: true,
              message:
                "Do not import runtime values from the @inkade/editor barrel; use @inkade/editor/core, @inkade/editor/render, @inkade/editor/composer, @inkade/editor/template, @inkade/editor/article, @inkade/editor/outline, or @inkade/editor/reader.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["apps/web/src/**/*.{ts,tsx,mts,cts}"],
    ignores: ["**/*.test.{ts,tsx,mts,cts}"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@inkade/editor",
              allowTypeImports: true,
              message:
                "Do not import runtime values from the @inkade/editor barrel; use @inkade/editor/core, @inkade/editor/render, @inkade/editor/composer, @inkade/editor/template, @inkade/editor/article, @inkade/editor/outline, or @inkade/editor/reader.",
            },
            {
              name: "@inkade/client-runtime/controllers",
              importNames: ["ObjectReplicaController"],
              allowTypeImports: true,
              message:
                "Web production code must obtain ObjectReplicaController through createSyncRuntimeCoordinator / SyncRuntimeCoordinator instead of importing ObjectReplicaController directly.",
            },
            {
              name: "@inkade/sdk",
              importNames: ["ObjectReplicaController"],
              allowTypeImports: true,
              message:
                "Web production code must obtain ObjectReplicaController through createSyncRuntimeCoordinator / SyncRuntimeCoordinator instead of importing ObjectReplicaController directly.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["apps/mobile/app/**/*.{ts,tsx,mts,cts}", "apps/mobile/src/**/*.{ts,tsx,mts,cts}"],
    ignores: [
      "apps/mobile/src/components/**/*.{ts,tsx}",
      "apps/mobile/src/lib/**/*.{ts,tsx}",
      "**/*.test.{ts,tsx,mts,cts}",
    ],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: MOBILE_RESTRICTED_IMPORTS,
        },
      ],
    },
  },
  {
    files: ["apps/mobile/src/components/**/*.{ts,tsx}", "apps/mobile/src/lib/**/*.{ts,tsx}"],
    ignores: ["**/*.test.ts", "**/*.test.tsx"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: MOBILE_RESTRICTED_IMPORTS,
          patterns: [
            {
              group: [
                "../features/*",
                "../../features/*",
                "../../../features/*",
                "**/features/**",
                "../app/*",
                "../../app/*",
                "../../../app/**",
                "**/app/**",
              ],
              message:
                "Shared mobile components and lib modules must remain layer-independent and cannot import from features/ or app/.",
            },
          ],
        },
      ],
    },
  },
  // Security primitive bans (merged per disjoint layer so flat-config no-restricted-syntax entries never shadow each other)
  {
    files: [
      "apps/server/src/services/**/*.ts",
      "apps/server/src/routes/**/*.ts",
      "apps/server/src/mcp/**/*.ts",
      "apps/server/src/realtime/**/*.ts",
      "apps/server/src/lib/**/*.ts",
    ],
    ignores: ["apps/server/src/lib/safe-unzip.ts", "**/*.test.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "ImportDeclaration[source.value='fflate'] > ImportSpecifier[imported.name='unzipSync']",
          message:
            "Do not import raw unzipSync from fflate; use safeUnzipEntries from apps/server/src/lib/safe-unzip.ts instead.",
        },
        {
          selector:
            "CallExpression[callee.name='unzipSync'], CallExpression[callee.property.name='unzipSync']",
          message:
            "Do not call raw unzipSync; use safeUnzipEntries from apps/server/src/lib/safe-unzip.ts instead.",
        },
        {
          selector: "CallExpression[callee.name='decodeURIComponent']",
          message:
            "Do not call raw decodeURIComponent; use safeDecodeUriComponent from @inkade/core instead.",
        },
      ],
    },
  },
  {
    files: [
      "packages/sdk/src/**/*.{ts,tsx}",
      "packages/client-runtime/src/**/*.{ts,tsx}",
      "packages/editor/src/**/*.{ts,tsx}",
      "packages/editor-host/src/**/*.{ts,tsx}",
      "packages/ui/src/**/*.{ts,tsx}",
      "apps/web/src/**/*.{ts,tsx}",
      "apps/clipper/src/**/*.{ts,tsx}",
      "apps/desktop/src/**/*.{ts,tsx}",
      "apps/mobile/app/**/*.{ts,tsx}",
      "apps/mobile/src/**/*.{ts,tsx}",
    ],
    ignores: [
      "**/*.test.ts",
      "**/*.test.tsx",
      "packages/ui/src/lib/download.ts",
      "packages/editor/src/core/MermaidZoomView.tsx",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.property.name='postMessage'][arguments.1.type='Literal'][arguments.1.value='*']",
          message:
            'Do not pass wildcard "*" as targetOrigin to postMessage; resolve an explicit targetOrigin instead.',
        },
        {
          selector: "CallExpression[callee.name='decodeURIComponent']",
          message:
            "Do not call raw decodeURIComponent; use safeDecodeUriComponent from @inkade/core instead.",
        },
        {
          selector:
            "CallExpression[callee.object.name='URL'][callee.property.name='createObjectURL']",
          message:
            "Do not call raw URL.createObjectURL directly; use saveBlob from @inkade/ui for downloads.",
        },
        {
          selector:
            "CallExpression[callee.object.name=/^(?:window|globalThis)$/][callee.property.name='confirm']",
          message:
            "Do not call window.confirm() in production UI; use ConfirmActionDialog or AlertDialog from @inkade/ui instead (W4-05 / W6-01).",
        },
      ],
    },
  },
  {
    files: [
      "packages/ui/src/lib/download.ts",
      "packages/editor/src/core/MermaidZoomView.tsx",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.property.name='postMessage'][arguments.1.type='Literal'][arguments.1.value='*']",
          message:
            'Do not pass wildcard "*" as targetOrigin to postMessage; resolve an explicit targetOrigin instead.',
        },
        {
          selector: "CallExpression[callee.name='decodeURIComponent']",
          message:
            "Do not call raw decodeURIComponent; use safeDecodeUriComponent from @inkade/core instead.",
        },
        {
          selector:
            "CallExpression[callee.object.name=/^(?:window|globalThis)$/][callee.property.name='confirm']",
          message:
            "Do not call window.confirm() in production UI; use ConfirmActionDialog or AlertDialog from @inkade/ui instead (W4-05 / W6-01).",
        },
      ],
    },
  },
  {
    files: [
      "packages/core/src/**/*.{ts,tsx}",
      "packages/migration-core/src/**/*.{ts,tsx}",
      "packages/cli/src/**/*.{ts,tsx}",
      "packages/clipper-core/src/**/*.{ts,tsx}",
      "packages/ade-kit/src/**/*.{ts,tsx}",
      "packages/db/src/**/*.{ts,tsx}",
    ],
    ignores: ["packages/core/src/url.ts", "**/*.test.ts", "**/*.test.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.name='decodeURIComponent']",
          message:
            "Do not call raw decodeURIComponent; use safeDecodeUriComponent from @inkade/core instead.",
        },
      ],
    },
  },
  // Stage B · W5-C: globally enforce closed domain literal sets across all workspace production code.
  {
    files: WORKSPACE_TS_FILES,
    ignores: [
      "**/*.test.{ts,tsx,mts,cts}",
      "**/*.spec.{ts,tsx,mts,cts}",
      "**/__tests__/**",
      "**/src/test/**",
      "**/test-utils/**",
      "**/test-helpers/**",
      "**/test-helpers.*",
      "**/fixtures/**",
      "packages/core/src/domain-literals.ts",
      "packages/db/src/schema/sqlite/**",
      "packages/db/src/migrations-inline.ts",
      "packages/ui/**",
      "packages/i18n/**",
    ],
    rules: {
      "inkade-arch/no-domain-literal": "error",
      "inkade-arch/no-domain-type-union": "error",
      "inkade-arch/no-domain-literal-write": "error",
    },
  },
  // Scripts lint config (allow node:/bun: and CLI console output; enforce strict TS hygiene)
  {
    files: ["scripts/**/*.{ts,tsx,mts,cts}"],
    languageOptions: {
      parserOptions: {
        project: "./tsconfig.scripts.json",
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      "inkade-arch": inkadeArchitecturePlugin,
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        {
          considerDefaultExhaustiveForUnions: true,
          allowDefaultCaseForExhaustiveSwitch: true,
          requireDefaultForNonUnion: false,
        },
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      "@typescript-eslint/ban-ts-comment": [
        "error",
        {
          "ts-ignore": true,
          "ts-nocheck": true,
          "ts-expect-error": "allow-with-description",
          minimumDescriptionLength: 8,
        },
      ],
      "no-nested-ternary": "error",
      "inkade-arch/no-as-never": "error",
      "inkade-arch/no-constant-true-type-predicate": "error",
    },
  },
  {
    files: ["apps/mobile/app/**/*.{ts,tsx}", "apps/mobile/src/**/*.{ts,tsx}"],
    ignores: ["**/*.test.ts", "**/*.test.tsx"],
    rules: {
      "no-nested-ternary": "error",
    },
  },
  {
    files: ["scripts/**/*.{js,mjs,cjs}"],
    rules: {
      "no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
    },
  },
  // E2E Playwright lint config
  {
    files: ["e2e/**/*.{ts,tsx,mts,cts}"],
    languageOptions: {
      parserOptions: {
        project: "./tsconfig.e2e.json",
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      "inkade-arch": inkadeArchitecturePlugin,
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        {
          considerDefaultExhaustiveForUnions: true,
          allowDefaultCaseForExhaustiveSwitch: true,
          requireDefaultForNonUnion: false,
        },
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      "@typescript-eslint/ban-ts-comment": [
        "error",
        {
          "ts-ignore": true,
          "ts-nocheck": true,
          "ts-expect-error": "allow-with-description",
          minimumDescriptionLength: 8,
        },
      ],
      "inkade-arch/no-skipped-or-focused-tests": "error",
      "inkade-arch/no-constant-true-type-predicate": "error",
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.property.name='waitForTimeout']",
          message:
            "Playwright waitForTimeout() is banned. Use deterministic waiting (expect(locator).toBeVisible(), waitForResponse, expect.poll, waitForTwoFrames, or page.clock).",
        },
        {
          selector:
            "CallExpression[callee.property.name='catch'][callee.object.callee.property.name=/^(isVisible|isEnabled|isChecked|click)$/]",
          message:
            "Do not swallow Playwright visibility/click failures with .catch(() => false/{}); assert state deterministically instead.",
        },
      ],
    },
  },
  // Permanent anti-rot hygiene rules for unit/integration tests
  {
    files: ["packages/**/*.test.{ts,tsx}", "apps/**/*.test.{ts,tsx}", "scripts/**/*.test.{ts,tsx}"],
    plugins: {
      "inkade-arch": inkadeArchitecturePlugin,
    },
    rules: {
      "inkade-arch/no-skipped-or-focused-tests": "error",
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.object.name='Bun'][callee.property.name='spawnSync'][arguments.0.type='ArrayExpression'][arguments.0.elements.0.value='bun'][arguments.0.elements.1.value='-e']",
          message:
            "Do not spawn inline `Bun.spawnSync(['bun', '-e', ...])` subprocesses in tests; use the shared DOM harness instead.",
        },
      ],
    },
  },
  {
    files: ["packages/**/*.test.{ts,tsx}", "apps/**/*.test.{ts,tsx}"],
    ignores: [
      "packages/ui/src/control-ui/skin.test.tsx",
      "packages/client-runtime/src/invalidation-symmetry.test.ts",
      "packages/db/src/repositories/sqlite/audit-hardening-migration.test.ts",
      "packages/db/src/repositories/sqlite/document-outline-cascade.test.ts",
      "apps/web/src/lib/session-isolation.test.ts",
      "apps/server/src/mcp-apps-plugins.test.ts",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.object.name='Bun'][callee.property.name='spawnSync'][arguments.0.type='ArrayExpression'][arguments.0.elements.0.value='bun'][arguments.0.elements.1.value='-e']",
          message:
            "Do not spawn inline `Bun.spawnSync(['bun', '-e', ...])` subprocesses in tests; use the shared DOM harness instead.",
        },
        {
          selector:
            "CallExpression[callee.name='readFileSync'], CallExpression[callee.property.name='readFileSync']",
          message:
            "Do not use readFileSync to regex-scan production source files in unit tests. Assert runtime behavior, or enforce architectural invariants via ESLint / check:deps / check:css-tokens.",
        },
      ],
    },
  },
  // Wave G2 SSOT shared-helper rules and strict production-only TS hygiene.
  {
    files: ALL_TYPECHECKED_TS_FILES,
    ignores: [...TEST_CODE_IGNORES, ...DECLARATIVE_DATA_IGNORES],
    plugins: {
      "inkade-arch": inkadeArchitecturePlugin,
    },
    rules: {
      "@typescript-eslint/ban-ts-comment": [
        "error",
        {
          "ts-ignore": true,
          "ts-nocheck": true,
          "ts-expect-error": true,
        },
      ],
      "no-nested-ternary": "error",
      "inkade-arch/no-ternary-fallback-evasion": "error",
      "inkade-arch/no-wrapped-double-cast": "error",
      "inkade-arch/no-math-random-id": "error",
      "inkade-arch/no-inline-replica-reader": "error",
      "inkade-arch/max-function-span-250": "error",
    },
  },
  // Keep described @ts-expect-error compile-time negative type tests working.
  {
    files: [
      "packages/**/*.test.{ts,tsx,mts,cts}",
      "apps/**/*.test.{ts,tsx,mts,cts}",
      "scripts/**/*.test.{ts,tsx,mts,cts}",
      "e2e/**/*.spec.{ts,tsx,mts,cts}",
      "**/__tests__/**/*.{ts,tsx,mts,cts}",
      "**/src/test/**/*.{ts,tsx,mts,cts}",
    ],
    rules: {
      "@typescript-eslint/ban-ts-comment": [
        "error",
        {
          "ts-ignore": true,
          "ts-nocheck": true,
          "ts-expect-error": "allow-with-description",
          minimumDescriptionLength: 8,
        },
      ],
    },
  },
];

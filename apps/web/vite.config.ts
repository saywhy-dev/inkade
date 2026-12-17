import { fileURLToPath } from "node:url";
import { Scanner } from "@tailwindcss/oxide";
import react from "@vitejs/plugin-react";
import { compile } from "tailwindcss";
import type { PluginOption } from "vite";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { createInkadeTailwindVitePlugin } from "../../scripts/tailwind-v4-compiler.ts";

function devCspRelaxPlugin(): PluginOption {
  return {
    name: "inkade-dev-csp-relax",
    apply: "serve",
    transformIndexHtml(html) {
      // Vite's React Fast Refresh injects an inline preamble in dev mode; prod keeps strict meta CSP.
      return html.replace(
        /\s*<meta\b[^>]*http-equiv=["']Content-Security-Policy["'][^>]*>\s*/i,
        "\n",
      );
    },
  };
}

const CRITICAL_OFFLINE_PREWARM_RE =
  /(?:^|\/)assets\/(?:GlobalCommandPalette|SettingsPage|OfflineSyncSettings|SyncAndMirrorSettings|SettingsPanelStateShell)[^/]*-[^/]+\.(?:js|css)$/;
const CORE_PREWARM_CHUNK_RE =
  /(?:^|\/)assets\/(?:vendor-(?:tiptap|markdown|structured|temporal)-|(?:AuthenticatedWorkspaceRoot|DailyOutlineView|DocumentListView|TasksView|InboxView|TrashPage|DocumentWorkspaceHost|DocumentDetailView|DocumentDetailStage|GlobalCommandPalette|SettingsPage|OfflineSyncSettings|SyncAndMirrorSettings|AppShell)[^/]*-)[^/]+\.(?:js|css)$/;
const HEAVY_ON_DEMAND_PREWARM_EXCLUDE_RE =
  /(?:^|\/)assets\/(?:vendor-(?:pdf|graph|tokenizer|shiki-)|icon-pack-|pdf\.worker|locale-en-us-)/;
// Already precached during SW install by Workbox `injectManifest.globPatterns`; omitting them from
// `prewarm-manifest.json` avoids downloading ~3 MB of shell assets a second time into `inkade-lazy-assets`.
const ALREADY_PRECACHED_SHELL_RE =
  /(?:^|\/)assets\/(?:index|vendor-(?:react|tanstack|base-ui|icons|i18n|forms)|preload-helper|sync-sqlite\.worker|wa-sqlite|OPFSCoopSyncVFS|FacadeVFS)-[^/]+\.(?:js|css|wasm)$/;

function prewarmManifestPlugin(): PluginOption {
  return {
    name: "inkade-prewarm-manifest",
    apply: "build",
    generateBundle(_outputOptions, bundle) {
      const priorityUrls = new Set<string>();
      const remainingUrls = new Set<string>();
      const visited = new Set<string>();
      const addChunkClosure = (fileName: string, target: Set<string>): void => {
        if (visited.has(fileName) || HEAVY_ON_DEMAND_PREWARM_EXCLUDE_RE.test(fileName)) {
          return;
        }
        visited.add(fileName);
        const asset = bundle[fileName];
        if (!asset || asset.type !== "chunk") return;
        if (!ALREADY_PRECACHED_SHELL_RE.test(fileName)) {
          target.add(`./${fileName.replace(/^\.?\//, "")}`);
        }
        for (const dep of asset.imports) {
          addChunkClosure(dep, target);
        }
        const meta = (asset as { readonly viteMetadata?: { readonly importedCss?: ReadonlySet<string> } })
          .viteMetadata;
        if (meta?.importedCss) {
          for (const cssFile of meta.importedCss) {
            if (
              !HEAVY_ON_DEMAND_PREWARM_EXCLUDE_RE.test(cssFile) &&
              !ALREADY_PRECACHED_SHELL_RE.test(cssFile)
            ) {
              target.add(`./${cssFile.replace(/^\.?\//, "")}`);
            }
          }
        }
      };

      for (const [fileName, asset] of Object.entries(bundle)) {
        if (asset.type === "chunk" && CRITICAL_OFFLINE_PREWARM_RE.test(fileName)) {
          addChunkClosure(fileName, priorityUrls);
        }
      }
      for (const [fileName, asset] of Object.entries(bundle)) {
        if (asset.type === "chunk" && CORE_PREWARM_CHUNK_RE.test(fileName)) {
          addChunkClosure(fileName, remainingUrls);
        }
      }

      const orderedUrls = [...[...priorityUrls].sort(), ...[...remainingUrls].sort()];
      this.emitFile({
        type: "asset",
        fileName: "prewarm-manifest.json",
        source: JSON.stringify({ urls: orderedUrls }),
      });
    },
  };
}

function isMissingDevBinaryOrManifestPath(rawUrl: string): boolean {
  const pathname = (rawUrl.split("?", 1)[0] ?? "").toLowerCase();
  return (
    pathname.endsWith(".wasm") ||
    pathname === "/prewarm-manifest.json" ||
    pathname.endsWith("/prewarm-manifest.json")
  );
}

function devMissingAssets404Plugin(): PluginOption {
  return {
    name: "inkade-dev-missing-assets-404",
    apply: "serve",
    configureServer(server) {
      const originalRequestUrls = new WeakMap<object, string>();
      server.middlewares.use((req, _res, next) => {
        if (typeof req.url === "string") {
          originalRequestUrls.set(req, req.url);
        }
        next();
      });

      return () => {
        server.middlewares.use((req, res, next) => {
          const origUrl = originalRequestUrls.get(req) ?? req.originalUrl ?? req.url;
          if (typeof origUrl === "string" && isMissingDevBinaryOrManifestPath(origUrl)) {
            res.statusCode = 404;
            res.setHeader("Content-Type", "text/plain; charset=utf-8");
            res.end("Not Found");
            return;
          }
          next();
        });
      };
    },
  };
}

const plugins: PluginOption[] = [
  devCspRelaxPlugin(),
  devMissingAssets404Plugin(),
  createInkadeTailwindVitePlugin({ compile, Scanner }),
  react(),
  prewarmManifestPlugin(),
  VitePWA({
    strategies: "injectManifest",
    srcDir: "src",
    filename: "sw.ts",
    injectRegister: false,
    registerType: "prompt",
    includeManifestIcons: false,
    manifest: {
      name: "Inkade — ADE-Native Knowledge Hub",
      short_name: "Inkade",
      description:
        "Dual-engine daily outliner and long-form research hub with server-enforced ADE scopes.",
      theme_color: "#4f46e5",
      background_color: "#ffffff",
      display: "standalone",
      start_url: "./",
      scope: "./",
      share_target: {
        action: "./inbox",
        method: "GET",
        params: {
          title: "title",
          text: "text",
          url: "url",
        },
      },
      icons: [
        {
          src: "icon.svg",
          sizes: "any",
          type: "image/svg+xml",
          purpose: "any",
        },
        {
          src: "icon-192.png",
          sizes: "192x192",
          type: "image/png",
          purpose: "any",
        },
        {
          src: "icon-512.png",
          sizes: "512x512",
          type: "image/png",
          purpose: "any",
        },
        {
          src: "icon-maskable-512.png",
          sizes: "512x512",
          type: "image/png",
          purpose: "maskable",
        },
      ],
    },
    injectManifest: {
      rollupFormat: "iife",
      maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      globPatterns: [
        "index.html",
        "theme-init.js",
        "icon.svg",
        "favicon.ico",
        "favicon-32.png",
        "apple-touch-icon.png",
        "icon-192.png",
        "assets/index-*.{js,css}",
        "assets/vendor-react-*.js",
        "assets/vendor-tanstack-*.js",
        "assets/vendor-base-ui-*.js",
        "assets/vendor-icons-*.js",
        "assets/vendor-i18n-*.js",
        "assets/vendor-forms-*.js",
        "assets/preload-helper-*.js",
        "assets/sync-sqlite.worker-*.js",
        "assets/wa-sqlite-*.{js,wasm}",
        "assets/OPFSCoopSyncVFS-*.js",
        "assets/FacadeVFS-*.js",
      ],
      globIgnores: [
        "**/vendor-mermaid*",
        "**/vendor-tokenizer*",
        "**/vendor-pdf*",
        "**/vendor-graph*",
        "**/vendor-calendar*",
        "**/vendor-temporal*",
        "**/vendor-katex*",
        "**/vendor-shiki-*",
        "**/icon-pack-*",
        "**/locale-en-us*",
        "**/pdf.worker*",
        "**/KaTeX_*.woff2",
        "**/icon-512*.png",
        "**/icon-maskable-512*.png",
        "**/wa-sqlite-worker*",
        "**/*async*.wasm",
        "**/*wa-sqlite-async*",
        "**/IDBBatchAtomicVFS*",
        "**/mc-wa-sqlite*",
        "**/*dynamic-main*",
        "**/*wa-sqlite-jspi*",
      ],
    },
  }),
];

const VENDOR_CHUNK_RULES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["vendor-react", ["node_modules/react/", "node_modules/react-dom/", "node_modules/scheduler/"]],
  ["vendor-tanstack", ["node_modules/@tanstack/"]],
  ["vendor-base-ui", ["node_modules/@base-ui/"]],
  ["vendor-i18n", ["/packages/i18n/src/", "node_modules/i18next", "node_modules/react-i18next"]],
  ["vendor-forms", ["node_modules/react-hook-form/", "node_modules/@hookform/", "node_modules/zod/"]],
  ["vendor-tiptap", ["@tiptap/", "node_modules/prosemirror-"]],
  [
    "vendor-katex",
    [
      "node_modules/katex/",
      "node_modules/rehype-katex/",
      "node_modules/remark-math/",
      "node_modules/micromark-extension-math/",
      "node_modules/mdast-util-math/",
    ],
  ],
  [
    "vendor-markdown",
    [
      "node_modules/react-markdown/",
      "node_modules/unified/",
      "node_modules/remark-",
      "node_modules/rehype-",
      "node_modules/mdast-",
      "node_modules/hast-",
      "node_modules/micromark",
    ],
  ],
  [
    "vendor-mermaid",
    [
      "node_modules/mermaid/",
      "node_modules/@mermaid-js/",
      "node_modules/langium/",
      "node_modules/chevrotain/",
    ],
  ],
  [
    "vendor-graph",
    ["node_modules/sigma/", "node_modules/graphology", "node_modules/@react-sigma/"],
  ],
  ["vendor-calendar", ["node_modules/@fullcalendar/"]],
  [
    "vendor-temporal",
    [
      "node_modules/temporal-polyfill/",
      "node_modules/rrule-temporal/",
      "node_modules/chrono-node/",
    ],
  ],
  ["vendor-tokenizer", ["node_modules/gpt-tokenizer/"]],
  ["vendor-structured", ["node_modules/papaparse/", "node_modules/yaml/"]],
  ["vendor-pdf", ["node_modules/pdfjs-dist/"]],
];

function resolveIconManualChunk(normalized: string): string | undefined {
  if (
    normalized.includes("/packages/ui/src/icons/packs/lucide.") ||
    normalized.includes("node_modules/lucide-react/")
  ) {
    return "icon-pack-lucide";
  }
  if (
    normalized.includes("/packages/ui/src/icons/packs/phosphor.") ||
    normalized.includes("node_modules/@phosphor-icons/")
  ) {
    return "icon-pack-phosphor";
  }
  if (
    normalized.includes("/packages/ui/src/icons/packs/pixel.") ||
    normalized.includes("/packages/ui/src/icons/PixelCustomIcons.") ||
    normalized.includes("node_modules/pixelarticons/")
  ) {
    return "icon-pack-pixel";
  }
  if (
    normalized.includes("/packages/ui/src/icons/packs/solar-duotone.") ||
    (normalized.includes("node_modules/@solar-icons/react/dist/icons/bold-duotone/") &&
      !/\/bold-duotone\/(?:calendar|chat-square-code|checklist-minimalistic|inbox|library|plug-circle)\./.test(
        normalized,
      ))
  ) {
    return "icon-pack-solar-duotone";
  }
  if (
    normalized.includes("/packages/ui/src/icons/adapters.") ||
    normalized.includes("/packages/ui/src/icons/SolarCustomIcons.") ||
    normalized.includes("/packages/ui/src/icons/packs/solar-linear.") ||
    normalized.includes("node_modules/@solar-icons/") ||
    normalized.includes("node_modules/kubai-icons")
  ) {
    return "vendor-icons";
  }
  return undefined;
}

function resolveManualChunk(id: string): string | undefined {
  const normalized = id.replace(/\\/g, "/");
  if (normalized.includes("vite/preload-helper")) return "preload-helper";
  const shikiMatch = normalized.match(
    /\/(?:@shikijs|shiki)\/(?:langs|themes)\/(?:dist\/)?([^/.]+)\./,
  );
  if (shikiMatch?.[1]) return `vendor-shiki-${shikiMatch[1]}`;
  if (normalized.includes("/packages/i18n/src/locales/en-US")) {
    return "locale-en-us";
  }
  const iconChunk = resolveIconManualChunk(normalized);
  if (iconChunk) return iconChunk;
  for (const [chunkName, patterns] of VENDOR_CHUNK_RULES) {
    if (patterns.some((pattern) => normalized.includes(pattern))) {
      return chunkName;
    }
  }
  return undefined;
}

export default defineConfig({
  base: "./",
  plugins,
  resolve: {
    alias: [
      {
        find: /^@inkade\/i18n$/,
        replacement: fileURLToPath(new URL("../../packages/i18n/src/lazy.ts", import.meta.url)),
      },
    ],
    dedupe: ["react", "react-dom"],
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:3456",
        changeOrigin: true,
        ws: true,
      },
      "/mcp": {
        target: "http://localhost:3456",
        changeOrigin: true,
      },
      "^/site/[^/]+/feed\\.xml$": {
        target: "http://localhost:3456",
        changeOrigin: true,
      },
    },
  },
  worker: {
    format: "es",
  },
  build: {
    outDir: "dist",
    sourcemap: process.env.INKADE_SOURCEMAP === "hidden" ? "hidden" : false,
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      treeshake: {
        moduleSideEffects(id) {
          const normalized = id.replace(/\\/g, "/");
          if (
            normalized.includes("/node_modules/gpt-tokenizer/") ||
            normalized.includes("/node_modules/chrono-node/") ||
            normalized.includes("/node_modules/rrule-temporal/") ||
            normalized.includes("/node_modules/temporal-polyfill/") ||
            normalized.endsWith("/packages/core/src/index.ts") ||
            normalized.endsWith("/packages/core/src/chunking.ts") ||
            normalized.endsWith("/packages/core/src/frontmatter.ts") ||
            normalized.includes("/packages/core/src/markdown/") ||
            normalized.endsWith("/packages/core/src/markdown-tasks.ts") ||
            normalized.endsWith("/packages/core/src/task-schemas.ts") ||
            normalized.endsWith("/packages/core/src/tasks.ts") ||
            normalized.includes("/packages/sdk/src/react/") ||
            normalized.endsWith("/packages/sync-engine/src/browser/wa-sqlite-worker.ts")
          ) {
            return false;
          }
          return true;
        },
      },
      output: {
        manualChunks: resolveManualChunk,
      },
    },
  },
});

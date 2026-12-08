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

const CORE_PREWARM_CHUNK_RE =
  /(?:^|\/)assets\/(?:vendor-(?:tiptap|markdown|structured|temporal)-|(?:AuthenticatedWorkspaceRoot|DailyOutlineView|DocumentListView|TasksView|InboxView|TrashPage|DocumentWorkspaceHost|DocumentDetailView|DocumentDetailStage|GlobalCommandPalette|SettingsPage|OfflineSyncSettings|AppShell)[^/]*-)[^/]+\.(?:js|css)$/;
const HEAVY_ON_DEMAND_PREWARM_EXCLUDE_RE =
  /(?:^|\/)assets\/(?:vendor-(?:pdf|graph|tokenizer|shiki-lang-)|pdf\.worker)/;

function prewarmManifestPlugin(): PluginOption {
  return {
    name: "inkade-prewarm-manifest",
    apply: "build",
    generateBundle(_outputOptions, bundle) {
      const urls = new Set<string>();
      const visited = new Set<string>();
      const addChunkClosure = (fileName: string): void => {
        if (visited.has(fileName) || HEAVY_ON_DEMAND_PREWARM_EXCLUDE_RE.test(fileName)) {
          return;
        }
        visited.add(fileName);
        const asset = bundle[fileName];
        if (!asset || asset.type !== "chunk") return;
        urls.add(`./${fileName.replace(/^\.?\//, "")}`);
        for (const dep of asset.imports) {
          addChunkClosure(dep);
        }
        const meta = (asset as { readonly viteMetadata?: { readonly importedCss?: ReadonlySet<string> } })
          .viteMetadata;
        if (meta?.importedCss) {
          for (const cssFile of meta.importedCss) {
            if (!HEAVY_ON_DEMAND_PREWARM_EXCLUDE_RE.test(cssFile)) {
              urls.add(`./${cssFile.replace(/^\.?\//, "")}`);
            }
          }
        }
      };

      for (const [fileName, asset] of Object.entries(bundle)) {
        if (asset.type === "chunk" && CORE_PREWARM_CHUNK_RE.test(fileName)) {
          addChunkClosure(fileName);
        }
      }

      const sortedUrls = [...urls].sort();
      this.emitFile({
        type: "asset",
        fileName: "prewarm-manifest.json",
        source: JSON.stringify({ urls: sortedUrls }),
      });
    },
  };
}

const plugins: PluginOption[] = [
  devCspRelaxPlugin(),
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
      maximumFileSizeToCacheInBytes: 2 * 1024 * 1024,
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
        "**/pdf.worker*",
        "**/KaTeX_*.woff2",
        "**/icon-512*.png",
        "**/icon-maskable-512*.png",
      ],
    },
  }),
];

export default defineConfig({
  base: "./",
  plugins,
  resolve: {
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
            normalized.includes("/packages/sdk/src/react/")
          ) {
            return false;
          }
          return true;
        },
      },
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, "/");
          if (normalized.includes("vite/preload-helper")) {
            return "preload-helper";
          }
          const shikiMatch = normalized.match(
            /\/(?:@shikijs|shiki)\/(?:langs|themes)\/(?:dist\/)?([^/.]+)\./,
          );
          if (shikiMatch?.[1]) {
            return `vendor-shiki-${shikiMatch[1]}`;
          }
          if (
            normalized.includes("node_modules/react/") ||
            normalized.includes("node_modules/react-dom/") ||
            normalized.includes("node_modules/scheduler/")
          ) {
            return "vendor-react";
          }
          if (normalized.includes("node_modules/@tanstack/")) {
            return "vendor-tanstack";
          }
          if (normalized.includes("node_modules/@base-ui/")) {
            return "vendor-base-ui";
          }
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
          if (
            normalized.includes("/packages/i18n/src/") ||
            normalized.includes("node_modules/i18next") ||
            normalized.includes("node_modules/react-i18next")
          ) {
            return "vendor-i18n";
          }
          if (
            normalized.includes("node_modules/react-hook-form/") ||
            normalized.includes("node_modules/@hookform/") ||
            normalized.includes("node_modules/zod/")
          ) {
            return "vendor-forms";
          }
          if (
            normalized.includes("@tiptap/") ||
            normalized.includes("node_modules/prosemirror-")
          ) {
            return "vendor-tiptap";
          }
          if (
            normalized.includes("node_modules/katex/") ||
            normalized.includes("node_modules/rehype-katex/") ||
            normalized.includes("node_modules/remark-math/") ||
            normalized.includes("node_modules/micromark-extension-math/") ||
            normalized.includes("node_modules/mdast-util-math/")
          ) {
            return "vendor-katex";
          }
          if (
            normalized.includes("node_modules/react-markdown/") ||
            normalized.includes("node_modules/unified/") ||
            normalized.includes("node_modules/remark-") ||
            normalized.includes("node_modules/rehype-") ||
            normalized.includes("node_modules/mdast-") ||
            normalized.includes("node_modules/hast-") ||
            normalized.includes("node_modules/micromark")
          ) {
            return "vendor-markdown";
          }
          if (
            normalized.includes("node_modules/mermaid/") ||
            normalized.includes("node_modules/@mermaid-js/") ||
            normalized.includes("node_modules/langium/") ||
            normalized.includes("node_modules/chevrotain/")
          ) {
            return "vendor-mermaid";
          }
          if (
            normalized.includes("node_modules/sigma/") ||
            normalized.includes("node_modules/graphology") ||
            normalized.includes("node_modules/@react-sigma/")
          ) {
            return "vendor-graph";
          }
          if (normalized.includes("node_modules/@fullcalendar/")) {
            return "vendor-calendar";
          }
          if (
            normalized.includes("node_modules/temporal-polyfill/") ||
            normalized.includes("node_modules/rrule-temporal/") ||
            normalized.includes("node_modules/chrono-node/")
          ) {
            return "vendor-temporal";
          }
          if (normalized.includes("node_modules/gpt-tokenizer/")) {
            return "vendor-tokenizer";
          }
          if (
            normalized.includes("node_modules/papaparse/") ||
            normalized.includes("node_modules/yaml/")
          ) {
            return "vendor-structured";
          }
          if (normalized.includes("node_modules/pdfjs-dist/")) {
            return "vendor-pdf";
          }
          return undefined;
        },
      },
    },
  },
});

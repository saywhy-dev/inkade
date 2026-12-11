import { existsSync, renameSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Scanner } from "@tailwindcss/oxide";
import react from "@vitejs/plugin-react";
import { compile } from "tailwindcss";
import type { PluginOption } from "vite";
import { defineConfig } from "vite";
import { createInkadeTailwindVitePlugin } from "../../scripts/tailwind-v4-compiler.ts";

const WEB_ROOT = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(WEB_ROOT, "dist-mobile-editor");

/**
 * Core Shiki grammars bundled in the standalone mobile-editor canvas.
 * Non-core languages gracefully fall back to plaintext inside `shiki-highlighter.ts`
 * so total mobile bundle size stays lean without breaking syntax highlighting.
 */
const MOBILE_CORE_SHIKI_LANGS = new Set([
  "bash",
  "css",
  "diff",
  "go",
  "html",
  "javascript",
  "json",
  "jsonc",
  "jsx",
  "markdown",
  "python",
  "rust",
  "shellscript",
  "sql",
  "tsx",
  "typescript",
  "yaml",
]);

const VIRTUAL_OMITTED_SHIKI = "\0inkade-mobile-omitted-shiki";
const VIRTUAL_NOOP_SKIN = "\0inkade-mobile-noop-skin";
const VIRTUAL_NOOP_SKETCH_RUNTIME = "\0inkade-mobile-noop-sketch-runtime";
const VIRTUAL_NOOP_READER_MARGINALIA = "\0inkade-mobile-noop-reader-marginalia";
const VIRTUAL_OMITTED_MERMAID_LAYOUT = "\0inkade-mobile-omitted-mermaid-layout";
const VIRTUAL_OMITTED_MERMAID_DIAGRAM = "\0inkade-mobile-omitted-mermaid-diagram";

/**
 * Exotic/secondary Mermaid v11 diagrams that pull in Cytoscape (~1.6 MiB),
 * the Langium `@mermaid-js/parser` runtime (~1.3 MiB), or niche layouts.
 * Core Mermaid diagrams (flowchart/graph, sequence, class, state, ER, gantt,
 * xychart, timeline) stay 100% bundled and interactive.
 */
const OMITTED_MERMAID_CHUNK_RE =
  /(?:^|\/)(?:architectureDiagram|abnfDiagram|ebnfDiagram|pegDiagram|railroadDiagram|cynefinDiagram|wardleyDiagram|infoDiagram|pieDiagram|gitGraphDiagram|swimlanesDiagram|ishikawaDiagram|vennDiagram|mindmap-definition|kanban-definition|c4Diagram|sankeyDiagram|blockDiagram|requirementDiagram|quadrantDiagram|journeyDiagram|diagram)-[^/]+\.mjs$|\/(?:classDiagram|stateDiagram)-(?!v2-)[^/]+\.mjs$/;

const MOBILE_EDITOR_INIT_SCRIPT = `(() => {
  try {
    const doc = document.documentElement;
    doc.dataset.mobileEditor = "true";
    const params = new URLSearchParams(window.location.search);
    const surface = params.get("surface");
    const paper = params.get("paper");
    const accent = params.get("accent");
    const isDark = surface === "dark" || surface === "dark-dimmed";
    if (isDark) doc.classList.add("dark");
    else doc.classList.remove("dark");
    if (surface === "light" || surface === "light-dimmed" || surface === "dark" || surface === "dark-dimmed") {
      doc.dataset.surface = surface;
    }
    if (paper === "default" || paper === "sepia") {
      doc.dataset.paper = paper;
    }
    if (accent) {
      doc.dataset.accent = accent;
    }
  } catch {}
})();
`;

function mobileEditorOptimizationPlugin(): PluginOption {
  return {
    name: "inkade-mobile-editor-optimize",
    enforce: "pre",
    resolveId(source, importer) {
      const normalizedSource = source.replace(/\\/g, "/");
      const shikiLangMatch = normalizedSource.match(/^(?:@shikijs|shiki)\/langs\/([^/.]+)\.mjs$/);
      if (shikiLangMatch?.[1] && !MOBILE_CORE_SHIKI_LANGS.has(shikiLangMatch[1])) {
        return VIRTUAL_OMITTED_SHIKI;
      }
      if (
        importer?.replace(/\\/g, "/").includes("/packages/ui/src/control-ui/skin-loader.ts") &&
        normalizedSource.startsWith("./skins/")
      ) {
        return VIRTUAL_NOOP_SKIN;
      }
      if (normalizedSource.includes("sketch-stroke-runtime")) {
        return VIRTUAL_NOOP_SKETCH_RUNTIME;
      }
      if (
        normalizedSource.endsWith("/ReaderMarginaliaSlot.tsx") ||
        normalizedSource === "./ReaderMarginaliaSlot.tsx" ||
        normalizedSource === "./article-reader/ReaderMarginaliaSlot.tsx"
      ) {
        return VIRTUAL_NOOP_READER_MARGINALIA;
      }
      if (
        importer?.replace(/\\/g, "/").includes("/mermaid/dist/") &&
        normalizedSource.includes("cose-bilkent-")
      ) {
        return VIRTUAL_OMITTED_MERMAID_LAYOUT;
      }
      if (
        importer?.replace(/\\/g, "/").includes("/mermaid/dist/") &&
        OMITTED_MERMAID_CHUNK_RE.test(normalizedSource)
      ) {
        return VIRTUAL_OMITTED_MERMAID_DIAGRAM;
      }
      return null;
    },
    load(id) {
      if (id === VIRTUAL_OMITTED_SHIKI) {
        return 'throw new Error("Shiki grammar omitted from lean mobile-editor bundle");';
      }
      if (id === VIRTUAL_NOOP_SKIN) {
        return "export {};";
      }
      if (id === VIRTUAL_NOOP_SKETCH_RUNTIME) {
        return "export function SketchStrokeRuntime() { return null; }";
      }
      if (id === VIRTUAL_NOOP_READER_MARGINALIA) {
        return [
          "export function ReaderMarginaliaSlot() { return null; }",
          "export function ReaderTopMarginaliaDrawerTrigger() { return null; }",
          "export function ReaderInlineMarginaliaLayer() { return null; }",
        ].join("\n");
      }
      if (id === VIRTUAL_OMITTED_MERMAID_LAYOUT) {
        return 'export const render = () => { throw new Error("cose-bilkent layout omitted in mobile-editor"); };';
      }
      if (id === VIRTUAL_OMITTED_MERMAID_DIAGRAM) {
        return 'throw new Error("Exotic Mermaid diagram omitted from lean mobile-editor bundle");';
      }
      return null;
    },
    transform(code, id) {
      // Modern iOS WKWebView & Android WebView natively support WOFF2; prune legacy .woff/.ttf KaTeX fonts (~800 KiB).
      if (id.replace(/\\/g, "/").endsWith("/katex/dist/katex.min.css")) {
        return {
          code: code.replace(/,url\(fonts\/[^)]+\.(?:woff|ttf)\) format\("(?:woff|truetype)"\)/g, ""),
          map: null,
        };
      }
      return null;
    },
  };
}

function mobileEditorBundlePlugin(): PluginOption {
  return {
    name: "inkade-mobile-editor-bundle",
    apply: "build",
    transformIndexHtml(html) {
      return html.replace(
        "</style>",
        '</style>\n    <script src="./mobile-editor-init.js"></script>',
      );
    },
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "mobile-editor-init.js",
        source: MOBILE_EDITOR_INIT_SCRIPT,
      });
    },
    closeBundle() {
      const builtHtml = join(OUT_DIR, "mobile-editor.html");
      const targetHtml = join(OUT_DIR, "index.html");
      if (existsSync(builtHtml)) {
        renameSync(builtHtml, targetHtml);
      }
    },
  };
}

function resolveMobileEditorChunk(id: string): string | undefined {
  const normalized = id.replace(/\\/g, "/");
  if (normalized.includes("vite/preload-helper")) {
    return "preload-helper";
  }
  const shikiMatch = normalized.match(
    /\/(?:@shikijs|shiki)\/(?:langs|themes)\/(?:dist\/)?([^/.]+)\./,
  );
  if (shikiMatch?.[1] && shikiMatch[1] !== "bash") {
    return `vendor-shiki-${shikiMatch[1]}`;
  }
  if (
    normalized.includes("node_modules/react/") ||
    normalized.includes("node_modules/react-dom/") ||
    normalized.includes("node_modules/scheduler/")
  ) {
    return "vendor-react";
  }
  if (normalized.includes("node_modules/@base-ui/")) {
    return "vendor-base-ui";
  }
  if (
    normalized.includes("/packages/ui/src/icons/adapters.") ||
    normalized.includes("/packages/ui/src/icons/SolarCustomIcons.") ||
    normalized.includes("/packages/ui/src/icons/packs/solar-linear.") ||
    normalized.includes("node_modules/@solar-icons/")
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
  if (normalized.includes("@tiptap/") || normalized.includes("node_modules/prosemirror-")) {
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
    normalized.includes("node_modules/papaparse/") ||
    normalized.includes("node_modules/yaml/")
  ) {
    return "vendor-structured";
  }
  return undefined;
}

const MOBILE_OMITTED_CSS_IMPORTS = new Set([
  "./fullcalendar.css",
  "@ctrl-ui/react/styles/recipes/calendar.css",
  "@ctrl-ui/react/styles/recipes/timeline.css",
  "@ctrl-ui/react/styles/recipes/resizable.css",
  "@ctrl-ui/react/styles/recipes/code-diff.css",
]);

export default defineConfig({
  root: WEB_ROOT,
  base: "./",
  publicDir: false,
  plugins: [
    mobileEditorOptimizationPlugin(),
    createInkadeTailwindVitePlugin(
      { compile, Scanner },
      { emptyImports: MOBILE_OMITTED_CSS_IMPORTS },
    ),
    react(),
    mobileEditorBundlePlugin(),
  ],
  resolve: {
    dedupe: ["react", "react-dom"],
  },
  build: {
    outDir: "dist-mobile-editor",
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 600,
    modulePreload: {
      resolveDependencies(_filename, deps) {
        return deps.filter((dep) => !/vendor-(?:mermaid|katex|shiki)-/.test(dep));
      },
    },
    rollupOptions: {
      input: resolve(WEB_ROOT, "mobile-editor.html"),
      treeshake: {
        moduleSideEffects(id) {
          const normalized = id.replace(/\\/g, "/");
          if (
            normalized.endsWith("/packages/core/src/index.ts") ||
            normalized.endsWith("/packages/core/src/chunking.ts") ||
            normalized.endsWith("/packages/core/src/frontmatter.ts") ||
            normalized.includes("/packages/core/src/markdown/") ||
            normalized.endsWith("/packages/core/src/markdown-tasks.ts") ||
            normalized.endsWith("/packages/core/src/task-schemas.ts") ||
            normalized.endsWith("/packages/core/src/tasks.ts")
          ) {
            return false;
          }
          return true;
        },
      },
      output: {
        manualChunks: resolveMobileEditorChunk,
      },
    },
  },
});

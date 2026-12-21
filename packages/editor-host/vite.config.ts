import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Scanner } from "@tailwindcss/oxide";
import react from "@vitejs/plugin-react";
import { compile } from "tailwindcss";
import type { PluginOption } from "vite";
import { defineConfig } from "vite";
import { createInkadeTailwindVitePlugin } from "../../scripts/tailwind-v4-compiler.ts";
import {
  loadMobileEditorVirtualModule,
  resolveMobileEditorVirtualId,
  type MobileEditorVirtualIds,
} from "./src/mobile-editor-vite-shims.ts";

const HOST_ROOT = dirname(fileURLToPath(import.meta.url));
const EDITOR_RESOLVE_ANCHOR = resolve(HOST_ROOT, "../../packages/editor/src/index.ts");

const VIRTUAL_OMITTED_SHIKI = "\0inkade-mobile-omitted-shiki";
const VIRTUAL_NOOP_SKIN = "\0inkade-mobile-noop-skin";
const VIRTUAL_NOOP_SKETCH_RUNTIME = "\0inkade-mobile-noop-sketch-runtime";
const VIRTUAL_NOOP_READER_MARGINALIA = "\0inkade-mobile-noop-reader-marginalia";
const VIRTUAL_OMITTED_MERMAID_LAYOUT = "\0inkade-mobile-omitted-mermaid-layout";
const VIRTUAL_OMITTED_MERMAID_DIAGRAM = "\0inkade-mobile-omitted-mermaid-diagram";
const VIRTUAL_NOOP_TASK_EMBED = "\0inkade-mobile-noop-task-embed";

const MOBILE_EDITOR_VIRTUAL_IDS: MobileEditorVirtualIds = {
  omittedShiki: VIRTUAL_OMITTED_SHIKI,
  noopSkin: VIRTUAL_NOOP_SKIN,
  noopSketchRuntime: VIRTUAL_NOOP_SKETCH_RUNTIME,
  noopReaderMarginalia: VIRTUAL_NOOP_READER_MARGINALIA,
  omittedMermaidLayout: VIRTUAL_OMITTED_MERMAID_LAYOUT,
  omittedMermaidDiagram: VIRTUAL_OMITTED_MERMAID_DIAGRAM,
  noopTaskEmbed: VIRTUAL_NOOP_TASK_EMBED,
};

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
    async resolveId(source, importer) {
      if (importer === VIRTUAL_NOOP_TASK_EMBED) {
        return this.resolve(source, EDITOR_RESOLVE_ANCHOR, { skipSelf: true });
      }
      return resolveMobileEditorVirtualId(source, importer, MOBILE_EDITOR_VIRTUAL_IDS);
    },
    load(id) {
      return loadMobileEditorVirtualModule(id, MOBILE_EDITOR_VIRTUAL_IDS);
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
  };
}

const VENDOR_CHUNK_RULES: readonly {
  readonly chunk: string;
  readonly patterns: readonly string[];
}[] = [
  {
    chunk: "vendor-react",
    patterns: [
      "node_modules/react/",
      "node_modules/react-dom/",
      "node_modules/scheduler/",
    ],
  },
  { chunk: "vendor-base-ui", patterns: ["node_modules/@base-ui/"] },
  {
    chunk: "vendor-icons",
    patterns: [
      "/packages/ui/src/icons/adapters.",
      "/packages/ui/src/icons/SolarCustomIcons.",
      "/packages/ui/src/icons/packs/solar-linear.",
      "node_modules/@solar-icons/",
    ],
  },
  { chunk: "locale-zh-cn", patterns: ["/packages/i18n/src/locales/zh-CN"] },
  { chunk: "locale-en-us", patterns: ["/packages/i18n/src/locales/en-US"] },
  {
    chunk: "vendor-i18n",
    patterns: [
      "/packages/i18n/src/",
      "node_modules/i18next",
      "node_modules/react-i18next",
    ],
  },
  { chunk: "vendor-tiptap", patterns: ["@tiptap/", "node_modules/prosemirror-"] },
  {
    chunk: "vendor-katex",
    patterns: [
      "node_modules/katex/",
      "node_modules/rehype-katex/",
      "node_modules/remark-math/",
      "node_modules/micromark-extension-math/",
      "node_modules/mdast-util-math/",
    ],
  },
  {
    chunk: "vendor-markdown",
    patterns: [
      "node_modules/dompurify/",
      "node_modules/react-markdown/",
      "node_modules/unified/",
      "node_modules/remark-",
      "node_modules/rehype-",
      "node_modules/mdast-",
      "node_modules/hast-",
      "node_modules/micromark",
    ],
  },
  {
    chunk: "vendor-mermaid",
    patterns: [
      "node_modules/mermaid/",
      "node_modules/@mermaid-js/",
      "node_modules/langium/",
      "node_modules/chevrotain/",
    ],
  },
  {
    chunk: "vendor-structured",
    patterns: ["node_modules/papaparse/", "node_modules/yaml/"],
  },
];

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
  for (const rule of VENDOR_CHUNK_RULES) {
    if (rule.patterns.some((pattern) => normalized.includes(pattern))) {
      return rule.chunk;
    }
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
  root: HOST_ROOT,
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
    alias: [
      {
        // Single i18next instance shared by apps/web, packages/ui and packages/editor inside
        // this build, with both catalogs deferred to independent dynamic chunks.
        find: /^@inkade\/i18n$/,
        replacement: fileURLToPath(new URL("../../packages/i18n/src/lazy-all.ts", import.meta.url)),
      },
    ],
    dedupe: ["react", "react-dom"],
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 600,
    modulePreload: {
      resolveDependencies(_filename, deps) {
        return deps.filter(
          (dep) => !/vendor-(?:mermaid|katex|shiki)-|locale-(?:zh-cn|en-us)-/.test(dep),
        );
      },
    },
    rollupOptions: {
      input: resolve(HOST_ROOT, "index.html"),
      treeshake: {
        moduleSideEffects(id) {
          const normalized = id.replace(/\\/g, "/");
          if (
            normalized.endsWith("/packages/core/src/index.ts") ||
            normalized.endsWith("/packages/core/src/chunking.ts") ||
            normalized.endsWith("/packages/core/src/frontmatter.ts") ||
            normalized.includes("/packages/core/src/markdown/") ||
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

import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const LAYER_ORDER = ["markdown", "core", "render", "composer", "article"] as const;
type EditorLayer = (typeof LAYER_ORDER)[number];

const LAYER_RANK: Readonly<Record<EditorLayer, number>> = {
  markdown: 0,
  core: 1,
  render: 2,
  composer: 3,
  article: 4,
};

const IMPORT_SPECIFIER_RE =
  /(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[^"'`\n]*?\s+from\s+)?["'](\.[^"']+)["']/g;

function walkSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkSourceFiles(fullPath));
    } else if (
      entry.isFile() &&
      /\.(ts|tsx)$/.test(entry.name) &&
      !/\.(test|spec)\.(ts|tsx)$/.test(entry.name)
    ) {
      results.push(fullPath);
    }
  }
  return results;
}

function getLayer(srcRoot: string, absPath: string): EditorLayer | null {
  const rel = relative(srcRoot, absPath);
  const top = rel.split(sep)[0];
  return LAYER_ORDER.find((layer) => layer === top) ?? null;
}

describe("@inkade/editor unidirectional DAG and god-component architecture", () => {
  const srcRoot = resolve(import.meta.dir, "..");

  it("enforces strict unidirectional layer imports: markdown -> core -> render -> composer -> article", () => {
    const violations: string[] = [];

    for (const layer of LAYER_ORDER) {
      const files = walkSourceFiles(join(srcRoot, layer));
      for (const file of files) {
        const content = readFileSync(file, "utf8");
        IMPORT_SPECIFIER_RE.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = IMPORT_SPECIFIER_RE.exec(content)) !== null) {
          const specifier = match[1];
          if (!specifier) continue;
          const resolved = resolve(dirname(file), specifier);
          const targetLayer = getLayer(srcRoot, resolved);
          if (targetLayer && LAYER_RANK[targetLayer] > LAYER_RANK[layer]) {
            violations.push(
              `${relative(srcRoot, file)} (${layer}) imports ${relative(srcRoot, resolved)} (${targetLayer})`,
            );
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("removes deleted legacy shims and prevents reverse node-views exports from article/extensions/index.ts", () => {
    const deletedPaths = [
      "article/extensions/search-replace.ts",
      "article/extensions/highlight.ts",
      "article/extensions/task-item.ts",
      "article/context.tsx",
      "article/menus/formatting-actions.ts",
      "composer/InkadeSmartPasteExtension.ts",
    ];
    for (const relPath of deletedPaths) {
      expect(existsSync(join(srcRoot, relPath))).toBe(false);
    }

    const extensionsIndex = readFileSync(join(srcRoot, "article", "extensions", "index.ts"), "utf8");
    expect(extensionsIndex).not.toContain("node-views/");
  });

  it("keeps decomposed shell components and menus within strict line budgets and <=500L max file size", () => {
    const budgets: ReadonlyArray<readonly [string, number]> = [
      ["article/ArticleEditor.tsx", 240],
      ["composer/RichMarkdownComposer.tsx", 240],
      ["core/DocumentFindBar.tsx", 260],
      ["core/blocks/InkadeViewBlock.tsx", 240],
      ["article/menus/EditorBubbleMenu.tsx", 260],
      ["article/menus/EditorDragHandle.tsx", 260],
      ["article/menus/AdeInlineActionMenu.tsx", 280],
    ];

    for (const [relPath, maxLines] of budgets) {
      const lines = readFileSync(join(srcRoot, relPath), "utf8").split("\n").length;
      expect(lines).toBeLessThanOrEqual(maxLines);
    }

    for (const layer of LAYER_ORDER) {
      for (const file of walkSourceFiles(join(srcRoot, layer))) {
        const lines = readFileSync(file, "utf8").split("\n").length;
        expect(lines).toBeLessThanOrEqual(500);
      }
    }
  });
});

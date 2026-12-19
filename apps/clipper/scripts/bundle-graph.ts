import { join } from "node:path";

/**
 * Extracts every statically or dynamically reachable relative `.js` specifier from a built chunk.
 *
 * Deliberately over-approximates (side-effect imports, `export … from`, and dynamic `import()`)
 * so heavy dependencies cannot escape inspection behind bundler-generated `chunk-*.js` indirection.
 */
export function parseStaticImportSpecifiers(code: string): string[] {
  const found = new Set<string>();
  const patterns = [
    /from\s*["']([^"']+)["']/g,
    /import\s*\(\s*["']([^"']+)["']\s*\)/g,
    /import\s*["']([^"']+)["']/g,
  ];
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) {
      const specifier = match[1];
      if (!specifier) continue;
      if (!specifier.startsWith("./") && !specifier.startsWith("../")) continue;
      if (!specifier.endsWith(".js")) continue;
      found.add(specifier);
    }
  }
  return [...found].sort();
}

/**
 * Extracts only eagerly evaluated static relative `.js` imports (omitting lazy `import()`),
 * used to guard extension UI critical paths against TipTap/LiquidJS/defuddle regressions.
 */
export function parseStaticOnlyImportSpecifiers(code: string): string[] {
  const found = new Set<string>();
  const patterns = [
    /from\s*["']([^"']+)["']/g,
    /import\s*["']([^"']+)["']/g,
  ];
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) {
      const specifier = match[1];
      if (!specifier) continue;
      if (!specifier.startsWith("./") && !specifier.startsWith("../")) continue;
      if (!specifier.endsWith(".js")) continue;
      found.add(specifier);
    }
  }
  return [...found].sort();
}

export function normalizeBundleRel(rel: string): string {
  const parts: string[] = [];
  for (const segment of rel.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return parts.join("/");
}

/** Builds the module graph of a built target directory, keyed by target-relative path. */
export function buildBundleGraph(
  modules: readonly { readonly rel: string; readonly code: string }[],
  parseSpecifiers: (code: string) => string[] = parseStaticImportSpecifiers,
): Map<string, readonly string[]> {
  const known = new Set(modules.map((module) => module.rel));
  const graph = new Map<string, readonly string[]>();
  for (const module of modules) {
    const edges: string[] = [];
    for (const specifier of parseSpecifiers(module.code)) {
      const resolvedRel = normalizeBundleRel(join(module.rel, "..", specifier));
      edges.push(known.has(resolvedRel) ? resolvedRel : `${resolvedRel}#missing`);
    }
    graph.set(module.rel, edges);
  }
  return graph;
}

/** Transitive closure of `root` over the module graph (root included). */
export function reachableClosure(
  graph: ReadonlyMap<string, readonly string[]>,
  root: string,
): Set<string> {
  const seen = new Set<string>();
  const queue = [root];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const next of graph.get(current) ?? []) {
      if (!seen.has(next)) queue.push(next);
    }
  }
  return seen;
}

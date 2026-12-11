import { reachableClosure } from "./bundle-graph.ts";

export interface AssetAttributionItem {
  readonly rel: string;
  readonly bytes: number;
  readonly sharePct: number;
  readonly role: "classic-content" | "entry" | "shared-chunk" | "stylesheet";
}

export interface EntryClosureAttribution {
  readonly root: string;
  readonly ownBytes: number;
  readonly sharedChunkBytes: number;
  readonly closureBytes: number;
  readonly moduleCount: number;
}

export interface TargetBundleAttribution {
  readonly targetName: string;
  readonly totalBytes: number;
  readonly totalModuleCount: number;
  readonly extensionClosureCount: number;
  readonly assets: readonly AssetAttributionItem[];
  readonly closures: readonly EntryClosureAttribution[];
}

function classifyAssetRole(
  rel: string,
  classicScripts: ReadonlySet<string>,
  extensionRoots: ReadonlySet<string>,
): AssetAttributionItem["role"] {
  if (rel === "styles.css") return "stylesheet";
  if (classicScripts.has(rel)) return "classic-content";
  if (extensionRoots.has(rel)) return "entry";
  return "shared-chunk";
}

function formatKb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)}KB`;
}

/**
 * Computes per-asset byte shares and per-entry transitive closure totals for one built
 * browser target directory so CI logs immediately pinpoint size regressions.
 */
export function buildTargetBundleAttribution(params: {
  readonly targetName: string;
  readonly moduleBytes: ReadonlyMap<string, number>;
  readonly stylesBytes: number;
  readonly graph: ReadonlyMap<string, readonly string[]>;
  readonly classicScripts: readonly string[];
  readonly extensionPageRoots: ReadonlySet<string>;
  readonly extensionClosureSize: number;
}): TargetBundleAttribution {
  const {
    targetName,
    moduleBytes,
    stylesBytes,
    graph,
    classicScripts,
    extensionPageRoots,
    extensionClosureSize,
  } = params;
  const classicSet = new Set(classicScripts);
  const rawAssets: Array<{
    readonly rel: string;
    readonly bytes: number;
    readonly role: AssetAttributionItem["role"];
  }> = [];

  for (const [rel, bytes] of moduleBytes) {
    rawAssets.push({
      rel,
      bytes,
      role: classifyAssetRole(rel, classicSet, extensionPageRoots),
    });
  }
  rawAssets.push({ rel: "styles.css", bytes: stylesBytes, role: "stylesheet" });

  const totalBytes = rawAssets.reduce((sum, item) => sum + item.bytes, 0);
  const assets: AssetAttributionItem[] = rawAssets
    .map((item) => ({
      ...item,
      sharePct: totalBytes > 0 ? Number(((item.bytes / totalBytes) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => (b.bytes !== a.bytes ? b.bytes - a.bytes : a.rel.localeCompare(b.rel)));

  const roots = [
    ...classicScripts,
    ...[...extensionPageRoots].filter((root) => graph.has(root)).sort(),
  ];
  const closures: EntryClosureAttribution[] = [];
  for (const root of roots) {
    if (!graph.has(root)) continue;
    const closure = reachableClosure(graph, root);
    const ownBytes = moduleBytes.get(root) ?? 0;
    let sharedChunkBytes = 0;
    for (const rel of closure) {
      if (rel !== root) sharedChunkBytes += moduleBytes.get(rel) ?? 0;
    }
    closures.push({
      root,
      ownBytes,
      sharedChunkBytes,
      closureBytes: ownBytes + sharedChunkBytes,
      moduleCount: closure.size,
    });
  }

  return {
    targetName,
    totalBytes,
    totalModuleCount: moduleBytes.size,
    extensionClosureCount: extensionClosureSize,
    assets,
    closures,
  };
}

/** Formats summary + per-entry closure + top-chunk byte attribution lines for CI logs. */
export function formatTargetBundleAttribution(
  attribution: TargetBundleAttribution,
  sizes: Readonly<Record<string, number>>,
  topLimit = 8,
): string {
  const summaryLine = `[verify] ${attribution.targetName}: OK (${Object.entries(sizes)
    .map(([k, v]) => `${k}=${formatKb(v)}`)
    .join(", ")}; total=${formatKb(attribution.totalBytes)}; closure=${
    attribution.totalModuleCount
  } modules / ${attribution.extensionClosureCount} extension-page)`;

  const closureParts = attribution.closures.map((c) =>
    c.moduleCount > 1
      ? `${c.root}=${formatKb(c.closureBytes)} (self ${formatKb(c.ownBytes)} + chunks ${formatKb(
          c.sharedChunkBytes,
        )}, ${c.moduleCount} mods)`
      : `${c.root}=${formatKb(c.closureBytes)}`,
  );
  const topAssets = attribution.assets.slice(0, topLimit);
  const topParts = topAssets.map(
    (asset) => `${asset.rel}=${formatKb(asset.bytes)} (${asset.sharePct.toFixed(1)}%)`,
  );

  return [
    summaryLine,
    `[verify] ${attribution.targetName} closures: ${closureParts.join(", ")}`,
    `[verify] ${attribution.targetName} top-chunks (${topAssets.length}/${attribution.assets.length}): ${topParts.join(
      ", ",
    )}`,
  ].join("\n");
}

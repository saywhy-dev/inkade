import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync, type Zippable } from "fflate";
import { z } from "zod";
import {
  INKADE_TOOL_DEFINITIONS,
  SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME,
} from "../packages/core/src/index.ts";
import { walkFiles } from "./lib/fs-walk.ts";

export type McpFormat = "mcpServers" | "opencode";
export type HooksFormat = "claude-code" | "cursor" | "copilot" | "antigravity";

export interface HarnessManifestEntry {
  readonly id: string;
  readonly profileName: string;
  readonly displayName: string;
  readonly description: string;
  readonly manifestPath: string;
  readonly mcpConfigPath: string;
  readonly mcpFormat: McpFormat;
  readonly hooksConfigPath?: string | undefined;
  readonly hooksFormat?: HooksFormat | undefined;
  readonly hookEvents: readonly string[];
  readonly monitorsConfigPath?: string | undefined;
  readonly extensionPath?: string | undefined;
  readonly commandPrefix: string;
}

export interface MarketplaceEntry {
  readonly path: string;
  readonly schema: string;
  readonly pluginIds: readonly string[];
}

export interface AdePluginManifestSpec {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly description: string;
  readonly repository: string;
  readonly binarySource: string;
  readonly binaryTargetRelPath: string;
  readonly harnesses: readonly HarnessManifestEntry[];
  readonly marketplaces: readonly MarketplaceEntry[];
}

export interface BuildAdePluginsResult {
  readonly distRoot: string;
  readonly zipPath: string;
  readonly harnesses: readonly string[];
  readonly marketplaces: readonly string[];
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const TEMPLATE_DIR = join(REPO_ROOT, "packaging", "ade-plugins");
const DIST_ROOT = join(REPO_ROOT, "dist", "ade-plugins");

function writeJson(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function writeText(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, "utf8");
}

const MCP_FORMAT_BUILDERS: Record<
  McpFormat,
  (harness: HarnessManifestEntry, binaryRef: string) => Record<string, unknown>
> = {
  opencode: (harness, binaryRef) => ({
    $schema: "https://opencode.ai/config.json",
    mcp: {
      inkade: {
        type: "local",
        command: ["node", binaryRef, "mcp", "--harness", harness.profileName],
      },
    },
  }),
  mcpServers: (harness, binaryRef) => ({
    mcpServers: {
      inkade: {
        command: "node",
        args: [binaryRef, "mcp", "--harness", harness.profileName],
      },
    },
  }),
};

function buildMcpConfig(harness: HarnessManifestEntry, binaryRef: string): Record<string, unknown> {
  return MCP_FORMAT_BUILDERS[harness.mcpFormat](harness, binaryRef);
}

const buildFlatTypedHooks = (
  events: readonly string[],
  hookCommand: (eventName: string) => string,
): Record<string, unknown> => ({
  hooks: Object.fromEntries(
    events.map((eventName) => [
      eventName,
      [{ type: "command", command: hookCommand(eventName) }],
    ]),
  ),
});

const HOOK_FORMAT_BUILDERS: Record<
  HooksFormat,
  (events: readonly string[], hookCommand: (eventName: string) => string) => Record<string, unknown>
> = {
  cursor: (events, hookCommand) => ({
    version: 1,
    hooks: Object.fromEntries(
      events.map((eventName) => [eventName, [{ command: hookCommand(eventName) }]]),
    ),
  }),
  copilot: buildFlatTypedHooks,
  antigravity: buildFlatTypedHooks,
  "claude-code": (events, hookCommand) => ({
    hooks: Object.fromEntries(
      events.map((eventName) => [
        eventName,
        [
          {
            matcher: "*",
            hooks: [{ type: "command", command: hookCommand(eventName) }],
          },
        ],
      ]),
    ),
  }),
};

function buildHooksConfig(
  harness: HarnessManifestEntry,
  binaryRef: string,
): Record<string, unknown> {
  const format = harness.hooksFormat ?? "claude-code";
  const hookCommand = (eventName: string) =>
    `node "${binaryRef}" hook ${eventName} --harness ${harness.profileName}`;
  return HOOK_FORMAT_BUILDERS[format](harness.hookEvents, hookCommand);
}

function buildMonitorsConfig(
  harness: HarnessManifestEntry,
  binaryRef: string,
): Record<string, unknown> {
  return {
    monitors: [
      {
        name: "inkade-wake-bus",
        command: "node",
        args: [binaryRef, "watch", "--harness", harness.profileName],
        description:
          "Subscribe to Inkade SSE wake events and deliver owner feedback to active sessions.",
      },
    ],
  };
}

function requireWakeProfile(profileName: string) {
  const profile = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME[profileName];
  if (!profile) {
    throw new Error(`Harness "${profileName}" not found in SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME.`);
  }
  return profile;
}

function buildPluginManifest(
  manifest: AdePluginManifestSpec,
  harness: HarnessManifestEntry,
): Record<string, unknown> {
  const profile = requireWakeProfile(harness.profileName);
  return {
    name: manifest.name,
    version: manifest.version,
    license: manifest.license,
    description: harness.description,
    harness: harness.profileName,
    wakeLevel: profile.level,
    wakesIdle: profile.wakesIdle,
    ...(profile.hookDialect ? { hookDialect: profile.hookDialect } : {}),
    mcpServers: `./${harness.mcpConfigPath}`,
    ...(harness.hooksConfigPath ? { hooks: `./${harness.hooksConfigPath}` } : {}),
    ...(harness.monitorsConfigPath ? { monitors: `./${harness.monitorsConfigPath}` } : {}),
    ...(harness.extensionPath ? { entrypoint: `./${harness.extensionPath}` } : {}),
    skills: ["./skills/inkade"],
  };
}

function buildPiExtensionSource(
  manifest: AdePluginManifestSpec,
  harness: HarnessManifestEntry,
): string {
  return `export const inkadePluginMetadata = ${JSON.stringify(
    {
      name: manifest.name,
      version: manifest.version,
      harness: harness.profileName,
      mcpCommand: ["node", `../${manifest.binaryTargetRelPath}`, "mcp", "--harness", harness.profileName],
      doctorCommand: [
        "node",
        `../${manifest.binaryTargetRelPath}`,
        "doctor",
        "--harness",
        harness.profileName,
        "--json",
      ],
    },
    null,
    2,
  )};

export default function registerInkadeExtension() {
  return inkadePluginMetadata;
}
`;
}

function renderSkillMarkdown(template: string, harness: HarnessManifestEntry): string {
  const profile = requireWakeProfile(harness.profileName);
  const toolLines = INKADE_TOOL_DEFINITIONS.map(
    (tool) =>
      `- \`${tool.mcpName}\` (\`${tool.toolset}\`, \`${tool.requiredPermission}\`, \`${tool.actionCategory}\`): ${tool.description}`,
  ).join("\n");

  return template
    .replaceAll("{{HARNESS_NAME}}", harness.profileName)
    .replaceAll("{{HARNESS_TITLE}}", harness.displayName)
    .replaceAll("{{WAKE_LEVEL}}", profile.level)
    .replaceAll("{{TOOL_COUNT}}", String(INKADE_TOOL_DEFINITIONS.length))
    .replaceAll("{{TOOL_CATALOG_LIST}}", toolLines)
    .replaceAll(
      "{{HOOK_EVENTS}}",
      harness.hookEvents.length > 0 ? harness.hookEvents.join(", ") : "MCP polling only",
    );
}

function buildMarketplaceJson(
  manifest: AdePluginManifestSpec,
  marketplaceEntry: MarketplaceEntry,
  harnessById: ReadonlyMap<string, HarnessManifestEntry>,
): Record<string, unknown> {
  const plugins = marketplaceEntry.pluginIds.map((id) => {
    const harness = harnessById.get(id);
    if (!harness) {
      throw new Error(`Marketplace "${marketplaceEntry.path}" references unknown plugin id "${id}".`);
    }
    return {
      name: `inkade-${harness.id}`,
      displayName: `Inkade for ${harness.displayName}`,
      version: manifest.version,
      description: harness.description,
      source: `./${harness.id}`,
      manifest: `./${harness.id}/${harness.manifestPath}`,
      harness: harness.profileName,
    };
  });

  return {
    name: "inkade-ade-marketplace",
    version: manifest.version,
    license: manifest.license,
    owner: {
      name: "Inkade",
      url: manifest.repository,
    },
    plugins,
  };
}

function createZipBuffer(
  sourceDir: string,
  skipRelPaths: ReadonlySet<string> = new Set(),
): Buffer {
  const relFiles = walkFiles(sourceDir, {
    rootDir: sourceDir,
    ignoreDirs: new Set(),
    relativePaths: true,
  });
  const entries: Zippable = {};

  for (const relPath of relFiles) {
    if (skipRelPaths.has(relPath)) continue;
    const filePath = join(sourceDir, relPath);
    const rawData = readFileSync(filePath);
    const st = statSync(filePath);
    const attrs = (st.mode & 0o111) !== 0 ? (0o100755 << 16) >>> 0 : (0o100644 << 16) >>> 0;
    entries[relPath] = [new Uint8Array(rawData), { os: 3, attrs, level: 6 }];
  }

  return Buffer.from(zipSync(entries));
}

const ADE_PLUGIN_MANIFEST_SCHEMA = z.object({
  name: z.string(),
  version: z.string(),
  license: z.string(),
  description: z.string(),
  repository: z.string(),
  binarySource: z.string(),
  binaryTargetRelPath: z.string(),
  harnesses: z.array(
    z.object({
      id: z.string(),
      profileName: z.string(),
      displayName: z.string(),
      description: z.string(),
      manifestPath: z.string(),
      mcpConfigPath: z.string(),
      mcpFormat: z.enum(["mcpServers", "opencode"]),
      hooksConfigPath: z.string().optional(),
      hooksFormat: z.enum(["claude-code", "cursor", "copilot", "antigravity"]).optional(),
      hookEvents: z.array(z.string()),
      monitorsConfigPath: z.string().optional(),
      extensionPath: z.string().optional(),
      commandPrefix: z.string(),
    }),
  ),
  marketplaces: z.array(z.object({ path: z.string(), schema: z.string(), pluginIds: z.array(z.string()) })),
});

export function buildAdePlugins(): BuildAdePluginsResult {
  const manifestPath = join(TEMPLATE_DIR, "manifest.json");
  const skillTemplatePath = join(TEMPLATE_DIR, "SKILL.template.md");
  const manifest = ADE_PLUGIN_MANIFEST_SCHEMA.parse(JSON.parse(readFileSync(manifestPath, "utf8")));
  const skillTemplate = readFileSync(skillTemplatePath, "utf8");

  // Step 1: Build @inkade/cli into packages/cli/dist/inkade-bridge.mjs
  execFileSync("bun", ["run", "--filter", "@inkade/cli", "build"], {
    cwd: REPO_ROOT,
    stdio: "inherit",
    shell: false,
  });

  const binarySourcePath = resolve(REPO_ROOT, manifest.binarySource);
  if (!existsSync(binarySourcePath)) {
    throw new Error(`Missing built CLI bridge binary at ${binarySourcePath}`);
  }

  // Step 2: Clean and rebuild dist/ade-plugins/
  // Bun 1.3.14 `bun install` on fresh checkouts can create an empty repo-root `dist/` with mode 0644 (missing +x).
  const distParent = dirname(DIST_ROOT);
  if (process.platform !== "win32" && existsSync(distParent)) {
    chmodSync(distParent, 0o755);
  }
  if (existsSync(DIST_ROOT)) {
    rmSync(DIST_ROOT, { recursive: true, force: true });
  }
  mkdirSync(DIST_ROOT, { recursive: true });

  const harnessById = new Map<string, HarnessManifestEntry>();
  for (const harness of manifest.harnesses) {
    harnessById.set(harness.id, harness);
    if (!(harness.profileName in SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME)) {
      throw new Error(
        `Manifest harness "${harness.profileName}" not found in SHIPPED_HARNESS_WAKE_PROFILES`,
      );
    }

    const bundleDir = join(DIST_ROOT, harness.id);
    const binaryRef = `${harness.commandPrefix}/${manifest.binaryTargetRelPath}`;
    const binaryDestPath = join(bundleDir, manifest.binaryTargetRelPath);
    mkdirSync(dirname(binaryDestPath), { recursive: true });
    copyFileSync(binarySourcePath, binaryDestPath);
    if (process.platform !== "win32") {
      chmodSync(binaryDestPath, 0o755);
    }

    writeJson(join(bundleDir, harness.manifestPath), buildPluginManifest(manifest, harness));
    writeJson(join(bundleDir, harness.mcpConfigPath), buildMcpConfig(harness, binaryRef));

    if (harness.hooksConfigPath) {
      writeJson(join(bundleDir, harness.hooksConfigPath), buildHooksConfig(harness, binaryRef));
    }
    if (harness.monitorsConfigPath) {
      writeJson(join(bundleDir, harness.monitorsConfigPath), buildMonitorsConfig(harness, binaryRef));
    }
    if (harness.extensionPath) {
      writeText(join(bundleDir, harness.extensionPath), buildPiExtensionSource(manifest, harness));
    }

    writeText(
      join(bundleDir, "skills", "inkade", "SKILL.md"),
      renderSkillMarkdown(skillTemplate, harness),
    );
  }

  // Step 3: Root-level Marketplace indexes
  for (const mp of manifest.marketplaces) {
    writeJson(join(DIST_ROOT, mp.path), buildMarketplaceJson(manifest, mp, harnessById));
  }

  // Step 4: Distributable archive
  const zipPath = join(DIST_ROOT, "inkade-ade-plugins.zip");
  const zipBuf = createZipBuffer(DIST_ROOT, new Set(["inkade-ade-plugins.zip"]));
  writeFileSync(zipPath, zipBuf);

  return {
    distRoot: DIST_ROOT,
    zipPath,
    harnesses: manifest.harnesses.map((h) => h.id),
    marketplaces: manifest.marketplaces.map((m) => m.path),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const result = buildAdePlugins();
  console.log(
    `Built ${result.harnesses.length} ADE plugin bundles (${result.harnesses.join(", ")}) -> ${result.distRoot}`,
  );
}

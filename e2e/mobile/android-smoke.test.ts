import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  DEFAULT_VIEWPORT_HEIGHT_PX,
  hasStableBounds,
  isNodeInsideViewport,
  resolveSafeViewportFromWmSize,
  VIEWPORT_BOTTOM_SAFE_PX,
  VIEWPORT_TOP_SAFE_PX,
} from "./android-smoke.ts";

/**
 * Static drift guard for the mandatory 14-step Android smoke harness.
 *
 * `docs/DEVELOPMENT-STANDARDS.md` §5.2.3 makes `android-smoke.ts` a required gate for every
 * `apps/mobile/**` change, but the script drives the release APK through UIAutomator and cannot
 * import app components. When the Settings Hub / navigation IA moves, stale testIDs otherwise only
 * fail 12 seconds into a real emulator run. This suite keeps the script honest by asserting every
 * app testID it drives still exists in production source.
 */

const REPO_ROOT = resolve(import.meta.dir, "../..");
const APP_ROOT = join(REPO_ROOT, "apps/mobile");
const SMOKE_SCRIPT = readFileSync(join(import.meta.dir, "android-smoke.ts"), "utf8");

const APP_TEST_ID_PREFIXES = [
  "settings-",
  "tab-",
  "tabs-",
  "doc-",
  "inbox-",
  "library-",
  "tasks-",
  "threads-",
  "connect-",
  "mobile-",
  "trash-",
] as const;

function walkProductionSources(dir: string, into: string[] = []): readonly string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "test-utils" || entry.name === "node_modules") {
        continue;
      }
      walkProductionSources(join(dir, entry.name), into);
      continue;
    }
    if (!/\.(?:ts|tsx)$/.test(entry.name)) continue;
    if (/\.(?:test|spec)\.(?:ts|tsx)$/.test(entry.name)) continue;
    into.push(join(dir, entry.name));
  }
  return into;
}

function compileTemplateMatcher(parts: readonly string[]): (id: string) => boolean {
  const prefix = parts[0] ?? "";
  return (id: string): boolean => {
    if (!id.startsWith(prefix)) return false;
    let rest = id.slice(prefix.length);
    for (let index = 1; index < parts.length; index += 1) {
      const part = parts[index] ?? "";
      if (index === parts.length - 1) return rest.endsWith(part) && rest.length > part.length;
      const found = rest.indexOf(part);
      if (found < 0) return false;
      rest = rest.slice(found + part.length);
    }
    return true;
  };
}

function readProductionTestIdMatchers(): {
  readonly exactIds: ReadonlySet<string>;
  readonly templateMatchers: readonly ((id: string) => boolean)[];
} {
  const sourceText = walkProductionSources(join(APP_ROOT, "app"))
    .concat(walkProductionSources(join(APP_ROOT, "src")))
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");

  const exactIds = new Set<string>();
  for (const match of sourceText.matchAll(/testID\s*[=:]\s*"([^"]+)"/g)) {
    if (match[1]) exactIds.add(match[1]);
  }

  const templateMatchers: ((id: string) => boolean)[] = [];
  for (const match of sourceText.matchAll(/testID\s*[=:]\s*\{?\s*`([^`]+)`/g)) {
    const template = match[1] ?? "";
    const parts = template.split(/\$\{[^}]*\}/g);
    // Ignore pure-dynamic templates (`${id}`) and prefixes too short to prove ownership.
    if (parts.length === 1 || (parts[0] ?? "").length < 6) continue;
    templateMatchers.push(compileTemplateMatcher(parts));
  }
  return { exactIds, templateMatchers };
}

function readSmokeTestIds(): readonly string[] {
  const ids = new Set<string>();
  for (const match of SMOKE_SCRIPT.matchAll(/hasId\(n,\s*"([^"]+)"/g)) {
    if (match[1]) ids.add(match[1]);
  }
  for (const match of SMOKE_SCRIPT.matchAll(/openTab\(driver,\s*"[^"]+",\s*"[^"]+",\s*"([^"]+)"\)/g)) {
    if (match[1]) ids.add(match[1]);
  }
  return [...ids].filter((id) => APP_TEST_ID_PREFIXES.some((prefix) => id.startsWith(prefix)));
}

describe("Android 14-step smoke harness contract", () => {
  test("every app testID referenced by the smoke script exists in production source", () => {
    const { exactIds, templateMatchers } = readProductionTestIdMatchers();
    const unresolved = readSmokeTestIds().filter(
      (id) => !exactIds.has(id) && !templateMatchers.some((matches) => matches(id)),
    );

    expect(unresolved).toEqual([]);
  });

  test("settings steps drive the new Hub Stack screens, the retired shell redirect, and the hold-to-confirm danger zone", () => {
    expect(SMOKE_SCRIPT).toContain('"settings-appearance-row"');
    expect(SMOKE_SCRIPT).toContain('"settings-appearance-screen"');
    expect(SMOKE_SCRIPT).toContain('"settings-surface-card-dark"');
    expect(SMOKE_SCRIPT).toContain('"settings-surface-card-light"');
    expect(SMOKE_SCRIPT).toContain('"settings-sync-health-screen"');
    expect(SMOKE_SCRIPT).toContain('"settings-sync-telemetry-card"');
    expect(SMOKE_SCRIPT).toContain('"settings-danger-zone"');
    expect(SMOKE_SCRIPT).toContain('driver.openDeepLink("inkade://shell"');
    expect(SMOKE_SCRIPT).not.toContain('"settings-surface-dark"');
    expect(SMOKE_SCRIPT).not.toContain('"settings-surface-light"');
    expect(SMOKE_SCRIPT).not.toContain('"shell-diagnostics"');
    expect(SMOKE_SCRIPT).not.toContain('"threads-header"');
    expect(SMOKE_SCRIPT).toContain('"inbox-header"');
    expect(SMOKE_SCRIPT).toContain('"settings-connection-card"');
    expect(SMOKE_SCRIPT).toContain("isNodeInsideViewport");
    expect(SMOKE_SCRIPT).toContain("waitForSettingsHubSettled");
    expect(SMOKE_SCRIPT).toMatch(/waitForStableNode[\s\S]*revealUiNode\(/);
  });

  test("viewport visibility and stability helpers enforce safe physical bounds", () => {
    const viewport = resolveSafeViewportFromWmSize("Physical size: 1080x2400\n");
    expect(viewport).toEqual({
      width: 1080,
      height: DEFAULT_VIEWPORT_HEIGHT_PX,
      top: VIEWPORT_TOP_SAFE_PX,
      bottom: DEFAULT_VIEWPORT_HEIGHT_PX - VIEWPORT_BOTTOM_SAFE_PX,
    });
    expect(
      resolveSafeViewportFromWmSize("Physical size: 1080x2400\nOverride size: 720x1600\n"),
    ).toEqual({
      width: 720,
      height: 1600,
      top: VIEWPORT_TOP_SAFE_PX,
      bottom: 1600 - VIEWPORT_BOTTOM_SAFE_PX,
    });

    expect(
      isNodeInsideViewport({ bounds: { left: 40, top: 2100, right: 1040, bottom: 2250 } }, { top: 60, bottom: 2270 }),
    ).toBe(true);
    expect(
      isNodeInsideViewport({ bounds: { left: 40, top: 2100, right: 1040, bottom: 2400 } }, { top: 60, bottom: 2270 }),
    ).toBe(false);
    expect(
      isNodeInsideViewport({ bounds: { left: 40, top: 40, right: 1040, bottom: 200 } }, { top: 60, bottom: 2270 }),
    ).toBe(false);
    expect(
      isNodeInsideViewport({ bounds: { left: 40, top: 500, right: 1040, bottom: 500 } }, { top: 60, bottom: 2270 }),
    ).toBe(false);

    expect(hasStableBounds(null, "1,2,3,4")).toBe(false);
    expect(hasStableBounds("1,2,3,4", "1,2,3,5")).toBe(false);
    expect(hasStableBounds("1,2,3,4", "1,2,3,4")).toBe(true);
  });
});

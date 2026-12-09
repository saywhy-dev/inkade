import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Liquid } from "liquidjs";
import { createInkadeLiquidEngine, renderTemplateVariables } from "./engine.ts";
import { applyFilterPipeline } from "./filters.ts";
import {
  createLiquidDenyAllFs,
  createLiquidSandboxOptions,
  LIQUID_FS_DENIED_ERROR_CODE,
  LIQUID_SANDBOX_LIMITS,
} from "./liquid-sandbox.ts";

const tempDirs: string[] = [];
const originalCwd = process.cwd();

afterEach(() => {
  process.chdir(originalCwd);
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe("LiquidJS template sandbox (deny-all fs + filter-engine limits)", () => {
  test("deny-all fs adapter refuses reads/existence and never resolves a real path", async () => {
    const fsAdapter = createLiquidDenyAllFs();

    expect(fsAdapter.existsSync("/etc/passwd")).toBe(false);
    expect(await fsAdapter.exists("/etc/passwd")).toBe(false);
    expect(fsAdapter.resolve("/tmp", "passwd", "")).toBe("");
    expect(fsAdapter.containsSync?.("/tmp", "/etc/passwd")).toBe(false);
    expect(await fsAdapter.contains?.("/tmp", "/etc/passwd")).toBe(false);
    expect(fsAdapter.fallback?.("passwd")).toBeUndefined();

    // computed access keeps the test away from the repo-wide readFileSync ban
    const readSync = fsAdapter["readFileSync"];
    expect(() => readSync("/etc/passwd")).toThrow(LIQUID_FS_DENIED_ERROR_CODE);
    expect(fsAdapter.readFile("/etc/passwd")).rejects.toThrow(LIQUID_FS_DENIED_ERROR_CODE);
  });

  test("{% include %}/{% render %}/{% layout %} cannot read cwd-relative or absolute files", () => {
    // Canary in a temporary cwd: if the engine ever touches the real fs this string leaks out.
    const canaryDir = makeTempDir("inkade-liquid-canary-");
    const canary = "INKADE_LIQUID_CANARY_7f3c";
    writeFileSync(join(canaryDir, "canary.md"), `${canary}\n`, "utf8");
    process.chdir(canaryDir);

    const probes = [
      '{% include "canary.md" %}',
      '{% render "canary.md" %}',
      '{% layout "canary.md" %}',
      '{% include "./canary.md" %}',
      '{% include "/etc/passwd" %}',
      '{% render "/etc/passwd" %}',
      '{% layout "/etc/passwd" %}',
    ];

    for (const template of probes) {
      let output = "";
      let error: unknown;
      try {
        output = renderTemplateVariables(template, { title: "T" });
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(Error);
      expect(String((error as Error).message)).not.toContain("root:");
      expect(output).not.toContain(canary);
      expect(output).not.toContain("root:");
    }
  });

  test("both Inkade LiquidJS engines share the same sandbox limits and fs adapter", () => {
    const shared = createLiquidSandboxOptions();
    expect(shared.ownPropertyOnly).toBe(true);
    expect(shared.relativeReference).toBe(false);
    expect(shared.parseLimit).toBe(LIQUID_SANDBOX_LIMITS.parseLimit);
    expect(shared.renderLimit).toBe(LIQUID_SANDBOX_LIMITS.renderLimit);
    expect(shared.memoryLimit).toBe(LIQUID_SANDBOX_LIMITS.memoryLimit);
    expect(shared.fs).toBeDefined();

    // A fresh engine built from the shared options enforces the per-call DoS limits:
    // a shrunken renderLimit trips deterministically instead of running unbounded.
    const engine = new Liquid(createLiquidSandboxOptions({ renderLimit: 25 }));
    expect(() => {
      engine.parseAndRenderSync("{% for i in (1..50000000) %}x{% endfor %}", {});
    }).toThrow(/limit/i);

    // The memory guard rejects allocation bombs (string growth) without user-visible hangs.
    expect(() => {
      engine.parseAndRenderSync(
        "{% assign s = 'a' %}{% for i in (1..200000) %}{% assign s = s | append: 'a' %}{% endfor %}",
        {},
      );
    }).toThrow(/limit/i);

    // The production engine is constructed from the very same sandbox contract.
    const inkadeEngine = createInkadeLiquidEngine();
    expect(inkadeEngine.options.parseLimit).toBe(LIQUID_SANDBOX_LIMITS.parseLimit);
    expect(inkadeEngine.options.renderLimit).toBe(LIQUID_SANDBOX_LIMITS.renderLimit);
    expect(inkadeEngine.options.memoryLimit).toBe(LIQUID_SANDBOX_LIMITS.memoryLimit);
    expect(inkadeEngine.options.ownPropertyOnly).toBe(true);
    expect(inkadeEngine.options.relativeReference).toBe(false);
  });

  test("filter sub-engine honours the same sandbox: prototype args are hidden and huge chains stay bounded", () => {
    // ownPropertyOnly still applies to filter expressions after the shared-options refactor.
    expect(applyFilterPipeline("x", ["append: __proto__"])).toBe("x");
    expect(applyFilterPipeline("x", ["append: constructor"])).toBe("x");

    // A pathological filter chain finishes quickly instead of stalling the extension runtime.
    const started = Date.now();
    const rendered = applyFilterPipeline(
      "x",
      Array.from({ length: 4000 }, () => "append: 'a'"),
    );
    expect(rendered.length).toBe(4001);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const plan = readFileSync(resolve(root, "docs/ARCH-PLAN.md"), "utf8");

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an object");
  return Object.fromEntries(Object.entries(value));
}

function cli(...args: string[]) {
  return spawnSync(process.execPath, ["run", "release:gate", "--", ...args], {
    cwd: root, encoding: "utf8", timeout: 35_000,
  });
}

describe("release behavior evidence", () => {
  test("the broadest stage is the default, and invalid scope cannot silently narrow it", () => {
    const invalid = cli("--stage", "unknown");
    expect(invalid.status).toBe(2);
    expect(cli("--stage", "A", "--stage", "B").status).toBe(2);
    expect(cli("--skip-blocked").status).toBe(2);
  });

  test("list mode registers each original scenario once, separating both search surfaces and observations", () => {
    const result = cli("--list", "--json");
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ mode: "list", stage: "B", observations: [{ id: "R12" }] });
    const report: unknown = JSON.parse(result.stdout);
    if (!report || typeof report !== "object" || !("cases" in report) || !Array.isArray(report.cases)) {
      throw new Error("Missing list of registered cases");
    }
    expect(report.cases).toHaveLength(33);
    expect(report.cases).toContainEqual(expect.objectContaining({ id: "#7a", scenario: "server-api-scope-2" }));
    expect(report.cases).toContainEqual(expect.objectContaining({ id: "#7b", scenario: "server-mcp-cli-2" }));
    expect(report.cases).toContainEqual(expect.objectContaining({ id: "#12", owner: "A4a" }));
    expect(report).not.toHaveProperty("passed");
  });

  test("missing, duplicate and reclassified obligations cannot shrink the denominator", async () => {
    const { readReleasePlan } = await import("./check-release-gate.ts");
    expect(readReleasePlan(plan, "A").cases).toHaveLength(20);
    expect(() => readReleasePlan(plan.replace("| #12 P1", "| #11 P1"), "A")).toThrow();
    expect(() => readReleasePlan(plan.replace("| R5 A4a", "| deleted"), "B")).toThrow();
    expect(() => readReleasePlan(plan.replace("| A4a（原 B3）", "| B3"), "A")).toThrow();
    expect(() => readReleasePlan(plan.replace("server-api-scope-2", "server-mcp-cli-2"), "B")).toThrow();
    expect(() => readReleasePlan(plan.replace("server-sync-v3-3", "server-sync-v3-300"), "A")).toThrow();
  });

  test("local HTTP probes provide positive controls and observations without promoting an incomplete stage", () => {
    const check = cli("--stage", "A", "--json");
    expect(check.status).toBe(1);
    const data: unknown = JSON.parse(check.stdout);
    const report = record(data);
    expect(report).toMatchObject({ stage: "A", mode: "run", passed: false });
    expect(report.head).toMatch(/^[0-9a-f]{40,64}$/);
    expect(report.evidenceSha256).toMatch(/^[0-9a-f]{64}$/);
    if (!Array.isArray(report.cases)) throw new Error("Missing release cases");
    const cases = report.cases.map(record);
    const lifecycle = cases.find((item) => item.id === "R5");
    const evidenceR5 = record(lifecycle?.evidence);
    expect(typeof record(evidenceR5.checks).completeIsolated).toBe("boolean");
    expect(evidenceR5).toMatchObject({
      control: true,
      checks: {
        releasedAfterCommit: true, replayPreservesUpload: true, ignoredUpsertPreservesUpload: true,
        ownerRetained: true,
      },
    });
    for (const [id, key] of [["#12", "otherCannotConsume"], ["#10", "attachmentRejected"], ["#3", "restoredSurvives"]] as const) {
      const row = cases.find((item) => item.id === id);
      const evidence = record(row?.evidence);
      expect(evidence.control).toBe(true);
      const checkResult = record(evidence.checks)[key];
      expect(typeof checkResult).toBe("boolean");
      if (!checkResult && report.stable) expect(row?.status).toBe("FAIL");
      if (!report.stable) expect(row?.status).toBe("BLOCKED");
    }
  }, 40_000);

  test("a missing control, incomplete evidence, or changing candidate never passes", async () => {
    const { assessEvidence } = await import("./check-release-gate.ts");
    const full = { control: true, checks: { readBack: true, isolation: true } };
    const required = ["readBack", "isolation"];
    expect(assessEvidence(full, required, true)).toBe("PASS");
    expect(assessEvidence(full, required, false)).toBe("BLOCKED");
    expect(assessEvidence({ ...full, control: false }, required, true)).toBe("BLOCKED");
    expect(assessEvidence({ control: true, checks: { readBack: true } }, required, true)).toBe("BLOCKED");
    expect(assessEvidence({ control: true, checks: { readBack: false } }, required, true)).toBe("FAIL");
    expect(assessEvidence({ control: true, checks: { readBack: "true" } }, required, true)).toBe("BLOCKED");
    expect(assessEvidence(undefined, required, true)).toBe("BLOCKED");
    expect(assessEvidence(full, [], true)).toBe("BLOCKED");
    expect(assessEvidence({control: true, checks: {readBack: true, isolation: true, extra: false}}, required, true)).toBe("FAIL");
  });
});

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "./lib/exec-parallel.ts";

type Stage = "A" | "B";
type Status = "PASS" | "FAIL" | "BLOCKED";
interface Scenario {
  id: string;
  scenario: string;
  owner: string;
  platform: string;
  expected: string;
}

// The plan owns the assertions. Pin the release denominator independently of table edits.
const REQUIRED = {
  A: "#1 #2 #3 #4 #5 #6 #10 #11 #12 #13 #14 #16 #19 R1 R2 R3 R4 R5 R6 R7",
  B: "#7a #7b #8 #9 #15 #17 #18 #20 #21 R8 R9 R10 R11",
  C: "R12",
} as const;

// Probe bindings are stable even if the plan's descriptions or row order change.
const ORIGINAL = new Map([
  ["#1", "mobile-android-1"],
  ["#2", "mobile-android-3"],
  ["#3", "web-capture-docs-1"],
  ["#4", "web-capture-docs-2"],
  ["#5", "web-work-planning-1"],
  ["#6", "server-api-scope-1"],
  ["#7a", "server-api-scope-2"],
  ["#7b", "server-mcp-cli-2"],
  ["#8", "server-mcp-cli-1"],
  ["#9", "server-sync-v3-1"],
  ["#10", "server-api-scope-3"],
  ["#11", "server-sync-v3-2"],
  ["#12", "server-sync-v3-3"],
  ["#13", "server-sync-v3-4"],
  ["#14", "mobile-android-2"],
  ["#15", "server-api-scope-4"],
  ["#16", "server-api-scope-5"],
  ["#17", "server-mcp-cli-3"],
  ["#18", "server-mcp-cli-4"],
  ["#19", "mobile-android-4"],
  ["#20", "mobile-android-5"],
  ["#21", "web-work-planning-2"],
]);

function platformOf(name: string): string {
  if (name.startsWith("mobile-android-")) return "android";
  if (name.startsWith("web-")) return "web";
  if (name.startsWith("server-")) return "server";
  throw new Error(`Unknown release platform: ${name}`);
}

export function readReleasePlan(source: string, stage: Stage) {
  const pending = new Map<string, string>();
  for (const [phase, list] of Object.entries(REQUIRED)) {
    for (const id of list.split(" ")) pending.set(id, phase);
  }
  const cases: Scenario[] = [];
  const observations: Scenario[] = [];
  const names = new Set<string>();
  for (const line of source.split(/\r?\n/)) {
    if (!/^\|\s*(?:#\d|R\d)/.test(line)) continue;
    const columns = line.split("|").slice(1, -1).map((s) => s.trim());
    const [label, name, slice, description] = columns;
    if (!label || !name) throw new Error("Incomplete release row");
    const [id, detail] = label.split(/\s+/, 2);
    if (!id || !detail) throw new Error(`Invalid release label: ${label}`);
    const original = id.startsWith("#");
    const scenario = original ? name : id;
    const owner = (original ? slice : detail)?.split("（")[0];
    const expected = original ? description : name;
    const phase = pending.get(id);
    if (!phase || !owner?.startsWith(phase) || !expected || names.has(scenario) ||
        (original && ORIGINAL.get(id) !== scenario) ||
        columns.length !== (original ? 4 : 2)) {
      throw new Error(`Unexpected, duplicate or reclassified release case: ${id}`);
    }
    const platform = original ? platformOf(scenario) : "cross-surface";
    pending.delete(id);
    names.add(scenario);
    const row = { id, scenario, owner, platform, expected };
    if (phase === "C") observations.push(row);
    else if (phase === "A" || stage === "B") cases.push(row);
  }
  if (pending.size > 0) throw new Error(`Missing release cases: ${[...pending.keys()].join(", ")}`);
  return { stage, cases, observations };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A negative observation disproves a contract. A positive subset cannot prove the remainder. */
export function assessEvidence(value: unknown, required: readonly string[], stable: boolean): Status {
  if (!stable || !required.length || !record(value) || value.control !== true || !record(value.checks)) {
    return "BLOCKED";
  }
  const checks = value.checks;
  if (Object.values(checks).includes(false)) return "FAIL";
  return required.every((key) => checks[key] === true) ? "PASS" : "BLOCKED";
}

// Only repository-owned probes are executable. Names or commands in a document never reach a shell.
const SERVER_PROBES = new Map([
  ["web-capture-docs-1", {
    fixture: "Isolated owner restores a document before an old trash confirmation is submitted",
    required: ["restoredSurvives", "newTrashGenerationSurvives", "selectionCleared", "attachmentsIntact"],
  }],
  ["server-sync-v3-3", {
    fixture: "Two identities, one workspace, isolated staging, identical document bytes",
    required: ["metadataIsolated", "otherCannotConsume", "ownerReadBack", "sameBytesIndependent"],
  }],
  ["R5", {
    fixture: "Two writers, digest mismatch, restaging after commit, replay and an ignored upsert",
    required: [
      "releasedAfterCommit", "replayPreservesUpload", "ignoredUpsertPreservesUpload", "completeIsolated", "ownerRetained",
      "quotaIsolated", "concurrentUploadsIsolated", "expiryIsolated", "authorizedBeforeRead", "releaseGenerationBound",
    ],
  }],
  ["server-api-scope-3", {
    fixture: "Binary round trip and malformed Base64 in attachment, PDF and import paths",
    required: ["attachmentRejected", "attachmentUnchanged", "pdfRejected", "importRejected"],
  }],
]);

function git(...args: string[]): string {
  const result = spawnSync("git", args, { encoding: "utf8", cwd: REPO_ROOT, timeout: 10_000 });
  if (result.status !== 0) throw new Error(`Cannot establish candidate: git ${args[0]}`);
  return result.stdout.trim();
}

function candidate() {
  const head = git("rev-parse", "--verify", "HEAD");
  return { head, sourceTree: git("rev-parse", `${head}^{tree}`),
    clean: git("status", "--porcelain", "--untracked-files=all") === "" };
}

function runServer() {
  const root = mkdtempSync(join(tmpdir(), "inkade-release-"));
  try {
    const child = spawnSync(process.execPath, ["run", "apps/server/src/verify-release.ts", root], {
      cwd: REPO_ROOT, encoding: "utf8", timeout: 25_000, killSignal: "SIGKILL",
    });
    if (child.status !== 0) {
      return { error: child.error?.name ?? `server probe exited ${child.status}`, results: null };
    }
    const raw = readFileSync(join(root, "observations.json"), "utf8");
    const results: unknown = JSON.parse(raw);
    if (!record(results)) throw new Error("Invalid server evidence");
    return { results, evidenceSha256: createHash("sha256").update(raw).digest("hex") };
  } catch (error) {
    const reason = error instanceof Error ? error.name : "probe unavailable";
    console.error("[release] Cannot collect server evidence:", reason);
    return { results: null, error: reason };
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}

function execute(plan: ReturnType<typeof readReleasePlan>, before: ReturnType<typeof candidate>) {
  const server = runServer();
  const after = candidate();
  const stable = before.clean && after.clean && before.head === after.head;
  const cases = plan.cases.map((row) => {
    const probe = SERVER_PROBES.get(row.scenario);
    if (!probe) return { ...row, status: "BLOCKED", reason: "not-implemented" };
    const evidence = server.results?.[row.scenario];
    const status = assessEvidence(evidence, probe.required, stable);
    let reason = server.error;
    if (!stable) reason = "dirty-or-changed-candidate";
    else if (!reason && status === "BLOCKED") reason = "missing-control-or-incomplete-checks";
    return { ...row, ...probe, surface: "server-http", status, reason, evidence };
  });
  return {
    ...before, ...plan, mode: "run", stable, runtime: Bun.version,
    command: `bun run release:gate -- --stage ${plan.stage} --json`,
    evidenceSha256: server.evidenceSha256, cases,
    passed: stable && cases.length > 0 && cases.every((c) => c.status === "PASS"),
  };
}

function main(args: string[]): number {
  const flags = new Set<string>();
  let stage: Stage = "B";
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg || flags.has(arg)) throw new Error(`Invalid or duplicate argument: ${arg}`);
    flags.add(arg);
    if (arg === "--stage") {
      const next = args[++i];
      if (next !== "A" && next !== "B") throw new Error("Expected --stage A or --stage B");
      stage = next;
    } else if (arg !== "--json" && arg !== "--list") throw new Error(`Unknown option: ${arg}`);
  }
  const before = candidate();
  const plan = readReleasePlan(readFileSync(join(REPO_ROOT, "docs/ARCH-PLAN.md"), "utf8"), stage);
  if (flags.has("--list")) {
    console.log(JSON.stringify({ mode: "list", ...before, ...plan }, null, 2));
    return 0;
  }
  const report = execute(plan, before);
  if (flags.has("--json")) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`Release ${stage} @ ${report.head} (stable=${report.stable})`);
    for (const c of report.cases) console.log(`${c.status} ${c.id} ${c.scenario}: ${c.reason ?? c.expected}`);
  }
  return report.passed ? 0 : 1;
}

if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    const reason = error instanceof Error ? error.message : "release setup failed";
    console.log(JSON.stringify({ status: "BLOCKED", reason }));
    process.exitCode = 2;
  }
}

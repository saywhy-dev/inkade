import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { auditPrivacyHygiene } from "./check-privacy-hygiene.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");

describe("privacy hygiene guard (P0-07)", () => {
  test("repository docs and shipped skill prompts contain zero private references", () => {
    const result = auditPrivacyHygiene(REPO_ROOT);
    expect(result.violations).toEqual([]);
    expect(result.passed).toBe(true);
  });

  test("flags personal home paths, thread storage, @thread refs, and private hostnames", () => {
    const root = mkdtempSync(join(tmpdir(), "inkade-privacy-hygiene-"));
    try {
      mkdirSync(join(root, "docs"), { recursive: true });
      mkdirSync(join(root, ".agents/skills/verify-sync-protocol"), { recursive: true });
      writeFileSync(
        join(root, "docs", "leak.md"),
        [
          "clean line",
          "path /Users/someone/private/file.md",
          "storage ~/.bb/thread-storage/thr_abc123/out",
          "runtime ~/.bb/runtime/global-skills/x/skills/statechart",
          "thread @thread:thr_abc123456",
          "bare thr_wh6uh4hisy",
          "host https://inkade.saywhy.dev/mcp",
        ].join("\n"),
      );
      const result = auditPrivacyHygiene(root);
      expect(result.passed).toBe(false);
      expect([...new Set(result.violations.map((v) => v.ruleId))].sort()).toEqual([
        "bb-runtime",
        "personal-home-path",
        "private-hostname",
        "thread-reference",
        "thread-storage",
      ]);
      expect(result.violations.every((v) => v.file === "docs/leak.md")).toBe(true);
      expect(
        result.violations.filter((v) => v.ruleId === "thread-reference").map((v) => v.match),
      ).toEqual(["thr_abc123", "@thread:thr_abc123456", "thr_wh6uh4hisy"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("scans root ledgers and archived openspec docs for internal references", () => {
    const root = mkdtempSync(join(tmpdir(), "inkade-privacy-roots-"));
    try {
      mkdirSync(join(root, "openspec/changes/archive/demo"), { recursive: true });
      writeFileSync(join(root, "GATES.md"), "CHECK: read <home>/.bb/thread-storage/thr_abc123/log\n");
      writeFileSync(
        join(root, "openspec/changes/archive/demo/design.md"),
        "Audit from @thread:thr_def456 and bare thr_ghi789.\n",
      );
      const result = auditPrivacyHygiene(root);
      expect(result.passed).toBe(false);
      expect(result.violations.map((v) => v.file).sort()).toEqual([
        "GATES.md",
        "GATES.md",
        "openspec/changes/archive/demo/design.md",
        "openspec/changes/archive/demo/design.md",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("passes clean fixtures and ignores unrelated source directories", () => {
    const root = mkdtempSync(join(tmpdir(), "inkade-privacy-clean-"));
    try {
      mkdirSync(join(root, "docs"), { recursive: true });
      mkdirSync(join(root, "apps/web/src"), { recursive: true });
      writeFileSync(join(root, "docs", "guide.md"), "Use https://notes.example.com and ~/.config/inkade.\n");
      writeFileSync(join(root, "apps/web/src/fixture.ts"), 'const p = "/Users/someone/x";\n');
      const result = auditPrivacyHygiene(root);
      expect(result.passed).toBe(true);
      expect(result.scannedFiles).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

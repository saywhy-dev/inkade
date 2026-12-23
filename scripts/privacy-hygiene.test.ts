import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  auditPrivacyHygiene,
  DEFAULT_PRIVACY_SCAN_ROOTS,
} from "./check-privacy-hygiene.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");

describe("privacy hygiene guard (P0-07)", () => {
  test("repository docs, shipped skill prompts, and all AGENTS.md files contain zero private references", () => {
    const result = auditPrivacyHygiene(REPO_ROOT);
    expect(result.agentsFiles).toEqual([
      "AGENTS.md",
      "apps/clipper/AGENTS.md",
      "apps/mobile/AGENTS.md",
    ]);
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

  test("recursively discovers nested AGENTS.md files while skipping build and vendor directories", () => {
    const root = mkdtempSync(join(tmpdir(), "inkade-privacy-agents-"));
    try {
      mkdirSync(join(root, "apps/mobile"), { recursive: true });
      mkdirSync(join(root, "packages/core/sub"), { recursive: true });
      mkdirSync(join(root, "node_modules/some-pkg"), { recursive: true });
      mkdirSync(join(root, "apps/web/dist"), { recursive: true });
      mkdirSync(join(root, ".git/hooks"), { recursive: true });
      mkdirSync(join(root, "apps/mobile/assets/web-dist"), { recursive: true });
      writeFileSync(join(root, "AGENTS.md"), "# Root\n");
      writeFileSync(
        join(root, "apps/mobile/AGENTS.md"),
        "Leaked /Users/someone/private and @thread:thr_nested99\n",
      );
      writeFileSync(join(root, "packages/core/sub/AGENTS.md"), "Clean nested guide.\n");
      writeFileSync(join(root, "node_modules/some-pkg/AGENTS.md"), "/Users/ignored/vendor\n");
      writeFileSync(join(root, "apps/web/dist/AGENTS.md"), "thr_ignored123\n");
      writeFileSync(join(root, ".git/hooks/AGENTS.md"), "/Users/ignored/git\n");
      writeFileSync(join(root, "apps/mobile/assets/web-dist/AGENTS.md"), "/Users/ignored/webdist\n");

      const result = auditPrivacyHygiene(root);
      expect(result.passed).toBe(false);
      expect(result.agentsFiles).toEqual([
        "AGENTS.md",
        "apps/mobile/AGENTS.md",
        "packages/core/sub/AGENTS.md",
      ]);
      expect(result.violations).toEqual([
        {
          file: "apps/mobile/AGENTS.md",
          line: 1,
          ruleId: "personal-home-path",
          match: "/Users/someone",
        },
        {
          file: "apps/mobile/AGENTS.md",
          line: 1,
          ruleId: "thread-reference",
          match: "@thread:thr_nested99",
        },
      ]);

      const clonedRootsResult = auditPrivacyHygiene(root, [...DEFAULT_PRIVACY_SCAN_ROOTS]);
      expect(clonedRootsResult.passed).toBe(false);
      expect(clonedRootsResult.agentsFiles).toEqual(result.agentsFiles);
      expect(clonedRootsResult.violations).toEqual(result.violations);

      const docsOnlyResult = auditPrivacyHygiene(root, ["docs"]);
      expect(docsOnlyResult.passed).toBe(true);
      expect(docsOnlyResult.agentsFiles).toEqual([]);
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

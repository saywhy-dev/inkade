#!/usr/bin/env bun
/**
 * Standalone code-smell baseline report (not added as a separate `check:static` gate).
 *
 *   bun run scripts/check-code-smell-report.ts          # human-readable summary
 *   bun run scripts/check-code-smell-report.ts --json   # machine-readable summary
 */
import { resolve } from "node:path";
import { scanCodeSmellRepo } from "./lib/code-smell-metrics.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");

function main(): void {
  const json = process.argv.includes("--json");
  const report = scanCodeSmellRepo(REPO_ROOT);
  const summary = {
    scannedFiles: report.scannedFiles,
    ratchetCandidates: {
      jsonParseAs: report.jsonParseAs.length,
      loggedOnlyCatches: report.loggedOnlyCatches.length,
      eslintDisableDirectives: report.eslintDisableDirectives,
      allowlistEntries: report.allowlistEntries,
      allowlistHits: report.allowlistHits,
    },
    eslintDisableDirectivesAll: report.eslintDisableDirectivesAll,
    eslintDisableByPackage: report.eslintDisableByPackage,
    jsonParseAsUnknown: report.jsonParseAsUnknown,
    allowlistViolations: report.allowlistViolations,
    reportOnly: {
      ...report.reportOnly,
      nestedTernaries: report.nestedTernaries.length,
      domainFallbackHits: report.domainFallbackHits.length,
      displayFallbackHits: report.displayFallbackHits.length,
      residualFallbackHits: report.residualFallbackHits.length,
    },
  };
  if (json) {
    console.log(JSON.stringify(summary, null, 2));
    if (summary.allowlistViolations.length > 0) process.exitCode = 1;
    return;
  }
  console.log("Inkade code-smell baseline report");
  console.log("─────────────────────────────────");
  console.log(`scanned production/script files: ${summary.scannedFiles} (self-scan excluded)`);
  for (const [key, value] of Object.entries(summary.ratchetCandidates)) {
    console.log(`  ${key}: ${value}`);
  }
  console.log(`  eslintDisableDirectivesAll (incl. tests/e2e): ${summary.eslintDisableDirectivesAll}`);
  for (const [name, counts] of Object.entries(summary.eslintDisableByPackage)) {
    console.log(`    ${name}: ${counts.production} production / ${counts.all} total`);
  }
  console.log(`  jsonParseAsUnknown: ${summary.jsonParseAsUnknown}`);
  console.log("");
  console.log("report-only breakdown:");
  for (const [key, value] of Object.entries(summary.reportOnly)) {
    console.log(`  ${key}: ${value}`);
  }
  if (summary.allowlistViolations.length > 0) {
    console.error("allowlist violations:");
    for (const v of summary.allowlistViolations) console.error(`  - ${v}`);
    process.exit(1);
  }
}

if (import.meta.main) main();

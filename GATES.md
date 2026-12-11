# Gates: Inkade Enterprise Kernel V2 — M0 Gate Hardening Pre-Flight

OWNS: docs/ENTERPRISE-KERNEL-V2-PLAN.md, GATES.md, package.json, tsconfig.base.json, apps/server/tsconfig.json, apps/server/tsconfig.verify.json, apps/server/src/app.ts, apps/server/src/routes/sandbox-host.ts, apps/clipper/src/background/utils.ts, eslint.config.mjs, scripts/**

Scope: Harden 5 existing anti-rot gates, split server verify-e2e tsconfig, enable noImplicitReturns, add 8 permanent static gates + inkade-arch/no-memory-pagination wired into check:static, and prove every new gate fails on live-repo negative injection before starting M1.

- [ ] M0-G0: gate ledger conforms to strict unlazy lint rules
  CHECK: node /Users/euanguo/.agents/skills/unlazy/scripts/gate-lint.mjs --strict GATES.md
  EXPECT: LINT OK
  EVIDENCE: pending

- [ ] M0-G1: plan v3.0 frozen in repo with Kill List baseline ledger on clean worktree rooted at main
  CHECK: bun -e 'import { spawnSync } from "node:child_process"; import { readFileSync } from "node:fs"; const br = spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" }).stdout.trim(); const anc = spawnSync("git", ["merge-base", "--is-ancestor", "8c6d5e06", "HEAD"]).status; const plan = readFileSync("docs/ENTERPRISE-KERNEL-V2-PLAN.md", "utf8"); const base = readFileSync("/Users/euanguo/.bb/thread-storage/thr_3ihg34viav/m0-kill-list-baseline.log", "utf8"); if (br !== "arch/enterprise-kernel-v2" || anc !== 0 || !plan.includes("FINAL v3.0") || !plan.includes("M0 基线实测") || !base.includes("BASELINE_CAPTURED")) process.exit(1); console.log("M0_G1_PLAN_BASELINE_VERIFIED");'
  EXPECT: M0_G1_PLAN_BASELINE_VERIFIED
  EVIDENCE: pending

- [ ] M0-G2: server verify-e2e tsconfig is split and tsconfig.base enables noImplicitReturns and noFallthroughCasesInSwitch
  CHECK: bun -e 'import { readFileSync } from "node:fs"; const base = JSON.parse(readFileSync("tsconfig.base.json", "utf8")); const srv = JSON.parse(readFileSync("apps/server/tsconfig.json", "utf8")); const ver = JSON.parse(readFileSync("apps/server/tsconfig.verify.json", "utf8")); const ok = base.compilerOptions.noImplicitReturns === true && base.compilerOptions.noFallthroughCasesInSwitch === true && Array.isArray(srv.exclude) && srv.exclude.includes("src/verify-e2e.ts") && Array.isArray(ver.include) && ver.include.includes("src/verify-e2e.ts"); if (!ok) process.exit(1); console.log("M0_G2_TSCONFIG_SPLIT_VERIFIED");'
  EXPECT: M0_G2_TSCONFIG_SPLIT_VERIFIED
  EVIDENCE: pending

- [ ] M0-G3: patched run-mutation-tests fails closed on missing targets and unmatched protected mutate paths
  CHECK: bun test scripts/static-guardrails.test.ts --test-name-pattern "mutation"
  EXPECT: /[1-9]\d* pass[\s\S]*0 fail/
  EVIDENCE: pending

- [ ] M0-G4: patched check-coverage-ratchet enforces requireInstrumentedFiles per bucket
  CHECK: bun test scripts/static-guardrails.test.ts --test-name-pattern "coverage-ratchet"
  EXPECT: /[1-9]\d* pass[\s\S]*0 fail/
  EVIDENCE: pending

- [ ] M0-G5: patched check-code-health enforces no ceiling increase against main
  CHECK: bun run scripts/check-code-health.ts --strict --assert-no-ceiling-increase --base-ref main
  EXPECT: ceiling increase check passed
  EVIDENCE: pending

- [ ] M0-G6: patched check-i18n excludes test files from dynamicPrefixes and remains symmetric
  CHECK: bun run check:i18n
  EXPECT: 0 unused keys
  EVIDENCE: pending

- [ ] M0-G7: patched check-mcp-ssot enforces tool cap, schema bounds, Id param coverage, and fail-closed ID_PREFIXES lookup
  CHECK: bun run check:mcp-ssot
  EXPECT: check:mcp-ssot passed
  EVIDENCE: pending

- [ ] M0-G8: all 8 new permanent static gates are wired into check:static and the full 19-gate static suite succeeds
  CHECK: bun run check:static
  EXPECT: [check:static] all 19 static gates completed
  EVIDENCE: pending

- [ ] M0-G9: ESLint inkade-arch/no-memory-pagination rule is active and full uncached workspace lint succeeds
  CHECK: bun run lint && bun -e 'console.log("M0_G9_WORKSPACE_LINT_CLEAN")'
  EXPECT: M0_G9_WORKSPACE_LINT_CLEAN
  EVIDENCE: pending

- [ ] M0-G10: guardrail, i18n, architecture ESLint, and new M0 gate unit and negative-control test suites succeed
  CHECK: bun test scripts/static-guardrails.test.ts scripts/check-i18n.test.ts scripts/eslint-plugin-inkade-architecture.test.ts scripts/m0-structural-gates.test.ts scripts/m0-db-serializer-gates.test.ts
  EXPECT: /[1-9]\d* pass[\s\S]*0 fail/
  EVIDENCE: pending

- [ ] M0-G11: live-repo negative-injection logs prove all 8 new static gates and no-memory-pagination fail on injected violations and pass after revert
  CHECK: bun -e 'import { readFileSync } from "node:fs"; const dir = "/Users/euanguo/.bb/thread-storage/thr_3ihg34viav/m0-neg-inject"; const gates = ["check-production-wiring", "check-ownership", "check-serializers", "check-persisted-shape", "check-gate-integrity", "check-orphans", "check-fts-schema", "check-tag-sites", "no-memory-pagination"]; for (const g of gates) { const failLog = readFileSync(`${dir}/${g}.fail.log`, "utf8"); const passLog = readFileSync(`${dir}/${g}.pass.log`, "utf8"); if (!failLog.includes("EXIT_CODE=1") || !passLog.includes("EXIT_CODE=0")) { console.error("Missing negative-control proof for", g); process.exit(1); } } console.log("M0_G11_ALL_NEGATIVE_CONTROLS_VERIFIED");'
  EXPECT: M0_G11_ALL_NEGATIVE_CONTROLS_VERIFIED
  EVIDENCE: pending

- [ ] M0-G12: full-repo typecheck and isolated verify-e2e tsconfig both succeed under noImplicitReturns
  CHECK: bun run typecheck && bunx tsc -p apps/server/tsconfig.verify.json --noEmit
  EXPECT: [typecheck] completed
  EVIDENCE: pending

- [ ] M0-G13: worktree working tree is clean after M0 commits and contains no unauthorized extra process docs
  CHECK: bun -e 'import { spawnSync } from "node:child_process"; import { existsSync } from "node:fs"; const st = spawnSync("git", ["status", "--porcelain"], { encoding: "utf8" }); if (st.status !== 0 || st.stdout.trim() !== "") { console.error("Dirty tree:\n" + st.stdout); process.exit(1); } if (existsSync("docs/z2o")) { console.error("Forbidden docs/z2o present"); process.exit(1); } console.log("M0_G13_CLEAN_TREE_VERIFIED");'
  EXPECT: M0_G13_CLEAN_TREE_VERIFIED
  EVIDENCE: pending

# Gates: Inkade Enterprise Kernel V2 — M0 Gate Hardening Pre-Flight

OWNS: docs/ENTERPRISE-KERNEL-V2-PLAN.md, GATES.md, package.json, tsconfig.base.json, apps/server/tsconfig.json, apps/server/tsconfig.verify.json, apps/server/src/app.ts, apps/server/src/routes/sandbox-host.ts, apps/clipper/src/background/utils.ts, eslint.config.mjs, scripts/**

Scope: Harden 5 existing anti-rot gates, split server verify-e2e tsconfig, enable noImplicitReturns, add 8 permanent static gates + inkade-arch/no-memory-pagination wired into check:static, and prove every new gate fails on live-repo negative injection before starting M1.

- [x] M0-G0: gate ledger conforms to strict unlazy lint rules
  CHECK: node /Users/euanguo/.agents/skills/unlazy/scripts/gate-lint.mjs --strict GATES.md
  EXPECT: LINT OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=d651bffb9b8cf0aeda875a153552093a731cd88828bdb4aeaf9ef61013369af3; exit=0; EXPECT=matched; output-sha256=48630b7361dd44ee870917b12c3d19b9d7bdea738aaca16bb04d4cab83b772d2; output-bytes=8; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M0-G1: plan v3.0 frozen in repo with Kill List baseline ledger on clean worktree rooted at main
  CHECK: bun -e 'import { spawnSync } from "node:child_process"; import { readFileSync } from "node:fs"; const br = spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" }).stdout.trim(); const anc = spawnSync("git", ["merge-base", "--is-ancestor", "8c6d5e06", "HEAD"]).status; const plan = readFileSync("docs/ENTERPRISE-KERNEL-V2-PLAN.md", "utf8"); const base = readFileSync("/Users/euanguo/.bb/thread-storage/thr_3ihg34viav/m0-kill-list-baseline.log", "utf8"); if (br !== "arch/enterprise-kernel-v2" || anc !== 0 || !plan.includes("FINAL v3.0") || !plan.includes("M0 基线实测") || !base.includes("BASELINE_CAPTURED")) process.exit(1); console.log("M0_G1_PLAN_BASELINE_VERIFIED");'
  EXPECT: M0_G1_PLAN_BASELINE_VERIFIED
  EVIDENCE: automatic-evidence=v1; definition-sha256=33316b0320c01aba63110415cea9d102de7a7e6a00d00352be102bc3ffaf14b7; exit=0; EXPECT=matched; output-sha256=5a004bebc94cecaa1196072c000cb99a8ff9400b2148ae79e5391de2a5059cd1; output-bytes=29; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M0-G2: server verify-e2e tsconfig is split and tsconfig.base enables noImplicitReturns and noFallthroughCasesInSwitch
  CHECK: bun -e 'import { readFileSync } from "node:fs"; const base = JSON.parse(readFileSync("tsconfig.base.json", "utf8")); const srv = JSON.parse(readFileSync("apps/server/tsconfig.json", "utf8")); const ver = JSON.parse(readFileSync("apps/server/tsconfig.verify.json", "utf8")); const ok = base.compilerOptions.noImplicitReturns === true && base.compilerOptions.noFallthroughCasesInSwitch === true && Array.isArray(srv.exclude) && srv.exclude.includes("src/verify-e2e.ts") && Array.isArray(ver.include) && ver.include.includes("src/verify-e2e.ts"); if (!ok) process.exit(1); console.log("M0_G2_TSCONFIG_SPLIT_VERIFIED");'
  EXPECT: M0_G2_TSCONFIG_SPLIT_VERIFIED
  EVIDENCE: automatic-evidence=v1; definition-sha256=9707ae81d1de473e11b50935d53229b571a7ca01ab66c98f2554f89ef0198e8c; exit=0; EXPECT=matched; output-sha256=e51958881bd77e4c427ecb055ad26e4f36c3814254b3935c12ed19b343a0ec43; output-bytes=30; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M0-G3: patched run-mutation-tests fails closed on missing targets and unmatched protected mutate paths
  CHECK: bun test scripts/static-guardrails.test.ts --test-name-pattern "mutation"
  EXPECT: /[1-9]\d* pass[\s\S]*0 fail/
  EVIDENCE: automatic-evidence=v1; definition-sha256=6292695f4a0c50d21728f86fd38b466082a30d76ccb496ed120571ebcddc4666; exit=0; EXPECT=matched; output-sha256=2382ccbca735478134fe1ec34d2eeaf980db0d7c55101eae4dfde2d605571ae0; output-bytes=2085; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M0-G4: patched check-coverage-ratchet enforces requireInstrumentedFiles per bucket
  CHECK: bun test scripts/static-guardrails.test.ts --test-name-pattern "coverage-ratchet"
  EXPECT: /[1-9]\d* pass[\s\S]*0 fail/
  EVIDENCE: automatic-evidence=v1; definition-sha256=af0bf6efc393fb8f8fe03a0bc98692202bf82c18e8025c7b28efcfd684948e69; exit=0; EXPECT=matched; output-sha256=0363a8508d4ecfb3de09bc4642b820a9a1af9d41e2334ffdedcc3413d760fd44; output-bytes=816; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M0-G5: patched check-code-health enforces no ceiling increase against main
  CHECK: bun run scripts/check-code-health.ts --strict --assert-no-ceiling-increase --base-ref main
  EXPECT: ceiling increase check passed
  EVIDENCE: automatic-evidence=v1; definition-sha256=a9dc29698e9dc13078e7162697cf98325d95360f007b460ed3d060ca59d1fefa; exit=0; EXPECT=matched; output-sha256=b827ca51a1b2405ea5469aba02020853c4c54a246e3f24499e4f3db5bf99a2e0; output-bytes=5028; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M0-G6: patched check-i18n excludes test files from dynamicPrefixes and remains symmetric
  CHECK: bun run check:i18n
  EXPECT: 0 unused keys
  EVIDENCE: automatic-evidence=v1; definition-sha256=60b6f384e4656661d64a5230b78100f3dd1991729a08e1709e7d729cc4a63f00; exit=0; EXPECT=matched; output-sha256=edf5e62892bf0161c3579dc9332d1f720a5d260720cf0b52d5bce812a08ef59b; output-bytes=124; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M0-G7: patched check-mcp-ssot enforces tool cap, schema bounds, Id param coverage, and fail-closed ID_PREFIXES lookup
  CHECK: bun run check:mcp-ssot
  EXPECT: check:mcp-ssot passed
  EVIDENCE: automatic-evidence=v1; definition-sha256=deb5c4bd688fcc2e23c68ef114cc9992a46cdeb5912bfb636dade2ca08307c8e; exit=0; EXPECT=matched; output-sha256=06ac09de05d45fa410606c8cba5eff83f1827a148c877662648a4ea795fbe767; output-bytes=118; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M0-G8: all 8 new permanent static gates are wired into check:static and the full 19-gate static suite succeeds
  CHECK: bun run check:static
  EXPECT: [check:static] all 19 static gates completed
  EVIDENCE: automatic-evidence=v1; definition-sha256=7b69220f572b55e52ebe87e4040d05ed271a994c255ee0e00ec19339f42bada4; exit=0; EXPECT=matched; output-sha256=8a64046ce301ac8493c6bb1df03617dee2c0df958a55f204dba29d35639237f0; output-bytes=725; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M0-G9: ESLint inkade-arch/no-memory-pagination rule is active and full uncached workspace lint succeeds
  CHECK: bun run lint && bun -e 'console.log("M0_G9_WORKSPACE_LINT_CLEAN")'
  EXPECT: M0_G9_WORKSPACE_LINT_CLEAN
  EVIDENCE: automatic-evidence=v1; definition-sha256=df026493b8a17991e49b13da9128d65261ffbc0c1db0fffd05bef5e2bcb0a5c3; exit=0; EXPECT=matched; output-sha256=5155c85da2a09552ce712000d8cd2260301b15e4343d7e10c81e74e195d7de44; output-bytes=58; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M0-G10: guardrail, i18n, architecture ESLint, and new M0 gate unit and negative-control test suites succeed
  CHECK: bun test scripts/static-guardrails.test.ts scripts/check-i18n.test.ts scripts/eslint-plugin-inkade-architecture.test.ts scripts/m0-structural-gates.test.ts scripts/m0-db-serializer-gates.test.ts
  EXPECT: /[1-9]\d* pass[\s\S]*0 fail/
  EVIDENCE: automatic-evidence=v1; definition-sha256=4dcf6bcd202a519e639ac85300510338b2c54a5225544f716f563b4b79f3bab5; exit=0; EXPECT=matched; output-sha256=0409599a0c3ac77063eb6761c888a6f54304c4cc3a7ac739fdfa5ce557714aed; output-bytes=18891; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M0-G11: live-repo negative-injection logs prove all 8 new static gates and no-memory-pagination fail on injected violations and pass after revert
  CHECK: bun -e 'import { readFileSync } from "node:fs"; const dir = "/Users/euanguo/.bb/thread-storage/thr_3ihg34viav/m0-neg-inject"; const gates = ["check-production-wiring", "check-ownership", "check-serializers", "check-persisted-shape", "check-gate-integrity", "check-orphans", "check-fts-schema", "check-tag-sites", "no-memory-pagination"]; for (const g of gates) { const failLog = readFileSync(`${dir}/${g}.fail.log`, "utf8"); const passLog = readFileSync(`${dir}/${g}.pass.log`, "utf8"); if (!failLog.includes("EXIT_CODE=1") || !passLog.includes("EXIT_CODE=0")) { console.error("Missing negative-control proof for", g); process.exit(1); } } console.log("M0_G11_ALL_NEGATIVE_CONTROLS_VERIFIED");'
  EXPECT: M0_G11_ALL_NEGATIVE_CONTROLS_VERIFIED
  EVIDENCE: automatic-evidence=v1; definition-sha256=abaaa10bfdc6db3abd3fad1d74c5130c49ad65b665c0656b97783e6040dec9fb; exit=0; EXPECT=matched; output-sha256=669928a1f35230375131684eb19d7185ecb0e4f7a7733a4155b15f17469198ff; output-bytes=38; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M0-G12: full-repo typecheck and isolated verify-e2e tsconfig both succeed under noImplicitReturns
  CHECK: bun run typecheck && bunx tsc -p apps/server/tsconfig.verify.json --noEmit
  EXPECT: [typecheck] completed
  EVIDENCE: automatic-evidence=v1; definition-sha256=7d50b7c89eefbc9e4424cf330434159370b0370354fb833a03f48a53a836d5db; exit=0; EXPECT=matched; output-sha256=3ba4ec12d97210c013f2f74072803e99ead955a7a2d6bb461f159ddbfd52785e; output-bytes=141; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M0-G13: worktree working tree is clean after M0 commits and only GATES.md and docs/ENTERPRISE-KERNEL-V2-PLAN.md are added/touched in docs or markdown since 8c6d5e06
  CHECK: bun -e 'import { spawnSync } from "node:child_process"; const st = spawnSync("git", ["status", "--porcelain"], { encoding: "utf8" }); if (st.status !== 0 || st.stdout.trim() !== "") { console.error("Dirty tree:\n" + st.stdout); process.exit(1); } const df = spawnSync("git", ["diff", "--name-only", "8c6d5e06..HEAD", "--", "docs/", "*.md"], { encoding: "utf8" }); const files = df.stdout.trim().split(/\r?\n/).filter(Boolean).sort(); if (df.status !== 0 || JSON.stringify(files) !== JSON.stringify(["GATES.md", "docs/ENTERPRISE-KERNEL-V2-PLAN.md"])) { console.error("Unexpected docs diff:", files); process.exit(1); } console.log("M0_G13_CLEAN_TREE_VERIFIED");'
  EXPECT: M0_G13_CLEAN_TREE_VERIFIED
  EVIDENCE: automatic-evidence=v1; definition-sha256=e4b7a23af1ddfe5eaa298868e4d8d5882a44f4f116ae62892c748476b2f77ed2; exit=0; EXPECT=matched; output-sha256=da7332ba4e0b30c6d4e6ced8bd2880689cbb4bf9b1ead039f57730bc6c64e99b; output-bytes=27; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

## M1 · @inkade/core Kernel, Sync Protocol V2 & AI-Native Contracts

- [x] M1-G1: EntityRegistry, assertRegistryComplete, protocol-lite subpath, and deterministic manifest hash are active
  CHECK: bun -e 'import { assertRegistryComplete, ENTITY_REGISTRY, ENTITY_TYPE_MANIFEST_HASH, SYNC_CLASS_A_ENTITY_TYPES, SYNC_CLASS_B_ENTITY_TYPES } from "./packages/core/src/index.ts"; import { PROTOCOL_LITE_ENTITY_TYPES, PROTOCOL_LITE_ID_PREFIXES } from "./packages/core/src/protocol-lite.ts"; assertRegistryComplete(); if (SYNC_CLASS_A_ENTITY_TYPES.length !== 17 || SYNC_CLASS_B_ENTITY_TYPES.length !== 8 || !ENTITY_TYPE_MANIFEST_HASH || PROTOCOL_LITE_ENTITY_TYPES.length < 17 || !PROTOCOL_LITE_ID_PREFIXES.task || Object.keys(ENTITY_REGISTRY).length < 17) process.exit(1); console.log("M1_G1_REGISTRY_VERIFIED");'
  EXPECT: M1_G1_REGISTRY_VERIFIED
  EVIDENCE: automatic-evidence=v1; definition-sha256=1a8e2d6894a1e55180a578a638c013f96ee136eda0b93f575794f688d4c499e7; exit=0; EXPECT=matched; output-sha256=469b54385a9b65fa9407f189791798159aa7f1495fdcdd3efd15eb4c09a890f3; output-bytes=24; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M1-G2: zero legacy symbols or deleted files remain inside packages/core
  CHECK: bun -e 'import { existsSync } from "node:fs"; import { spawnSync } from "node:child_process"; const bannedFiles = ["packages/core/src/markdown-tasks.ts", "packages/core/src/types/highlights.ts", "packages/core/src/highlights.ts", "packages/core/src/mcp/tools/highlights.ts"]; for (const f of bannedFiles) { if (existsSync(f)) { console.error("Banned file exists:", f); process.exit(1); } } const rg = spawnSync("rg", ["-n", "-e", "tasks_inbox", "-e", "TaskTargetId", "-e", "TASK_SOURCE_ENGINES", "-e", "DocumentTaskRecord", "-e", "toMarkdownOutlineNode", "-e", "markdown_task\\.patch", "-e", "\\ballowedKinds\\b", "-e", "inkade\\.wake\\.v1", "-e", "attachment\\.bind_document", "packages/core/src/"], { encoding: "utf8" }); if (rg.status === 0 && rg.stdout.trim().length > 0) { console.error("Legacy symbols found:\n" + rg.stdout); process.exit(1); } console.log("M1_G2_CORE_ZERO_LEGACY_VERIFIED");'
  EXPECT: M1_G2_CORE_ZERO_LEGACY_VERIFIED
  EVIDENCE: automatic-evidence=v1; definition-sha256=22d2d1172064a455d5ea2c5a5a478243cd989e5a7cd506cd03038f4ad14e0227; exit=0; EXPECT=matched; output-sha256=3236c485761035edd056079ec8befdd9f6642415f729302f01d9e2940c58f353; output-bytes=32; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M1-G3: Sync Protocol V2 breaking version, schema version, and generalized CVR/assignedFields contracts are locked
  CHECK: bun -e 'import { SYNC_MIN_PROTOCOL_VERSION, SYNC_MAX_PROTOCOL_VERSION, SYNC_SCHEMA_VERSION, syncPullRequestSchema, syncPushMutationResultSchema } from "./packages/core/src/index.ts"; const pullOk = syncPullRequestSchema.safeParse({ clientId: "cli_1", minProtocolVersion: 2, maxProtocolVersion: 2, mode: "cvr_reconcile", cvrRoots: { roots: [{ entityType: "task", entityIds: ["tsk_1"] }] } }).success; const pullV1Rejected = !syncPullRequestSchema.safeParse({ clientId: "cli_1", minProtocolVersion: 1, maxProtocolVersion: 1, mode: "delta" }).success; const pushOk = syncPushMutationResultSchema.safeParse({ mutationId: "m1", status: "applied", assignedFields: { sequenceNumber: 42, taskKey: "INK-42" } }).success; if (SYNC_MIN_PROTOCOL_VERSION !== 2 || SYNC_MAX_PROTOCOL_VERSION !== 2 || SYNC_SCHEMA_VERSION !== 2 || !pullOk || !pullV1Rejected || !pushOk) process.exit(1); console.log("M1_G3_SYNC_V2_VERIFIED");'
  EXPECT: M1_G3_SYNC_V2_VERIFIED
  EVIDENCE: automatic-evidence=v1; definition-sha256=18ed363544633b6f7ee7665432255a16b19dc42b7aabe1979380be88268d7da1; exit=0; EXPECT=matched; output-sha256=1988da30a3e6003df2a1158a4424e67964df26496fd14b05e3109489a46850d8; output-bytes=23; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M1-G4: @inkade/core and @inkade/i18n pass TypeScript typecheck cleanly
  CHECK: bun run --filter @inkade/core --filter @inkade/i18n typecheck && bun -e 'console.log("M1_G4_CORE_I18N_TYPECHECK_OK")'
  EXPECT: M1_G4_CORE_I18N_TYPECHECK_OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=75a8f5fd457c00d03b36110c5233430ceaf3f8e8e57ff26360944f02caf6c5fa; exit=0; EXPECT=matched; output-sha256=689b43de6b572a972c3aa64c024b6a774ae45a804317608be3a2d31b059fda9e; output-bytes=115; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M1-G5: @inkade/i18n entities catalog is symmetric with zero unused keys
  CHECK: bun run check:i18n
  EXPECT: 0 unused keys
  EVIDENCE: automatic-evidence=v1; definition-sha256=60b6f384e4656661d64a5230b78100f3dd1991729a08e1709e7d729cc4a63f00; exit=0; EXPECT=matched; output-sha256=fe630aab27085d4c4fcd294595e00ad076605770c3748ef628d15fea3ad8efc6; output-bytes=124; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M1-G6: all @inkade/core unit and property-based tests succeed
  CHECK: bun test packages/core
  EXPECT: /[1-9]\d* pass[\s\S]*0 fail/
  EVIDENCE: automatic-evidence=v1; definition-sha256=97bdd5a33e82213962b07fd4d90d270e3a159d3ce49dbbf357b77b2f0986be55; exit=0; EXPECT=matched; output-sha256=3deef9216d6dba1ee28ef2e3d3d29bc766ce3a87b3aecb0b2c41760dc5c39fd5; output-bytes=47989; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M1-G7: uncached lint on packages/core and packages/i18n passes and code-health ceilings have zero regression
  CHECK: bun run lint -- packages/core packages/i18n && bun run scripts/check-code-health.ts --strict --assert-no-ceiling-increase --base-ref main
  EXPECT: ceiling increase check passed
  EVIDENCE: automatic-evidence=v1; definition-sha256=e8f91036b8bc0bb2b18160c4d738f71afbc37c8761cfbebf9ad0dcd252889485; exit=0; EXPECT=matched; output-sha256=037f92290082e01c8c7f95d0389613a64e7968e721a1450125be45805cd9ff28; output-bytes=5072; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M1-G8: core mutation testing and gate integrity succeed with retired markdown-tasks target
  CHECK: bun run test:mutation -- --mutate packages/core/src/scope.ts,packages/core/src/filter-rules.ts,packages/core/src/agent-control.ts,packages/core/src/guidance.ts,packages/core/src/entity-registry.ts && bun run check:gate-integrity
  EXPECT: [check:gate-integrity] PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=e93a21ffb544e4f918afd96d0185bf4e8a1e8d44cae16cb64b955515d43cc63a; exit=0; EXPECT=matched; output-sha256=dbccd27a70ff60d7443c313d3b6e8bb58b3a4cb804f607454aa4ba4ad675be1c; output-bytes=1693; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries


## M2 · @inkade/db Single Baseline, entity_roots, Generic Cross-Cutting & First-Class Repos

- [x] M2-G1: single baseline SQLite migrations (0000_enterprise_kernel + 0001_fts5) match migrations-inline and include entity_roots, tasks, projects, workflow_states, task_sequence_counters, task_assignments, search_index, and guidance trust triggers
  CHECK: bun -e 'import { Database } from "bun:sqlite"; import { readdirSync, readFileSync } from "node:fs"; const files = readdirSync("packages/db/drizzle").filter(f => f.endsWith(".sql")).sort(); if (JSON.stringify(files) !== JSON.stringify(["0000_enterprise_kernel.sql", "0001_fts5.sql"])) { console.error("Unexpected migrations:", files); process.exit(1); } const db = new Database(":memory:"); db.exec("PRAGMA foreign_keys = ON;"); for (const f of files) { for (const stmt of readFileSync("packages/db/drizzle/" + f, "utf8").split("--> statement-breakpoint")) { if (stmt.trim()) db.exec(stmt); } } const tables = new Set(db.query("SELECT name FROM sqlite_master WHERE type = \x27table\x27").all().map(r => r.name)); const triggers = new Set(db.query("SELECT name FROM sqlite_master WHERE type = \x27trigger\x27").all().map(r => r.name)); const reqTables = ["entity_roots", "workflow_states", "task_sequence_counters", "projects", "project_milestones", "tasks", "task_reminders", "focus_sessions", "task_assignments", "entity_tags", "entity_links", "entity_comments", "entity_attachments", "entity_property_schemas", "entity_property_index", "entity_chunks", "search_index", "search_fts", "sync_workspace_state"]; const banned = ["document_tasks", "document_tags", "document_links", "document_highlights", "highlight_comments", "space_property_schemas", "document_chunks"]; for (const t of reqTables) if (!tables.has(t)) { console.error("Missing table:", t); process.exit(1); } for (const b of banned) if (tables.has(b)) { console.error("Banned legacy table present:", b); process.exit(1); } if (!triggers.has("trg_spaces_guidance_trust_insert") || !triggers.has("trg_projects_guidance_trust_insert")) { console.error("Missing guidance trust triggers:", [...triggers]); process.exit(1); } console.log("M2_G1_SINGLE_BASELINE_VERIFIED tables=" + tables.size + " triggers=" + triggers.size);'
  EXPECT: M2_G1_SINGLE_BASELINE_VERIFIED
  EVIDENCE: automatic-evidence=v1; definition-sha256=4d7399f16460725cd9835e5ef5b66b5fcd5d4ca60a165bc883be1010d1ed7449; exit=0; EXPECT=matched; output-sha256=7ac45647a38268ccbd42fbf69479fe95e7a38e442b345e96276c3555cfb213ff; output-bytes=52; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M2-G2: zero legacy tables, legacy symbols, or deleted helper/repo files remain inside packages/db
  CHECK: bun -e 'import { existsSync } from "node:fs"; import { spawnSync } from "node:child_process"; const bannedFiles = ["packages/db/src/repositories/sqlite/task-sync-helpers.ts", "packages/db/src/repositories/sqlite/highlights.ts", "packages/db/src/repositories/sqlite/highlight-comments.ts", "packages/db/src/repositories/sqlite/links.ts", "packages/db/src/repositories/sqlite/property-schema.repo.ts", "packages/db/src/repositories/sqlite/helpers.ts"]; for (const f of bannedFiles) if (existsSync(f)) { console.error("Banned file exists:", f); process.exit(1); } const rg = spawnSync("rg", ["-n", "-e", "\\bdocument_tasks\\b", "-e", "\\bdocument_tags\\b", "-e", "\\bdocument_links\\b", "-e", "\\bdocument_highlights\\b", "-e", "\\bhighlight_comments\\b", "-e", "\\bspace_property_schemas\\b", "-e", "\\bdocument_chunks\\b", "-e", "tasks_inbox", "-e", "\\ballowedKinds\\b", "-e", "taskScheduledDate", "-e", "taskSpawnedNextNodeId", "packages/db/src/", "packages/db/drizzle/"], { encoding: "utf8" }); if (rg.status === 0 && rg.stdout.trim().length > 0) { console.error("Legacy matches:\n" + rg.stdout); process.exit(1); } console.log("M2_G2_DB_ZERO_LEGACY_VERIFIED");'
  EXPECT: M2_G2_DB_ZERO_LEGACY_VERIFIED
  EVIDENCE: automatic-evidence=v1; definition-sha256=27c8fb1e5f78df3fbaad7c07bf3f26c3694a797a7a2caf6dd744583313dddab9; exit=0; EXPECT=matched; output-sha256=5720542d8d6725a02eb1d1f303d85b86935636192b435762a66f6dbc2dcb1f60; output-bytes=30; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M2-G3: check:orphans passes in v2 mode proving composite entity_roots FK cascade on all 9 polymorphic tables
  CHECK: bun run check:orphans
  EXPECT: [check:orphans] PASS (phase=v2
  EVIDENCE: automatic-evidence=v1; definition-sha256=4fc4b8db4fc30275012ee0066d52e8e8ae531e8a0739eeae00b57c5983e9e9fb; exit=0; EXPECT=matched; output-sha256=311d8583efc24f951d50afded59ae66d3969013ac6fda3e8438f251e31eae4d7; output-bytes=296; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M2-G4: check:fts-schema and check:tag-sites pass cleanly on v2 schema
  CHECK: bun run check:fts-schema && bun run check:tag-sites
  EXPECT: [check:tag-sites] PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=b9e68e9fcca5267305450bd1d96a1a426391778869350a84921c97cef37d862d; exit=0; EXPECT=matched; output-sha256=c03576c2f70f0b495c7ccd76cb0bb99f9a736897f1cae135224ea6696d2e24ed; output-bytes=231; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M2-G5: @inkade/core and @inkade/db pass TypeScript typecheck cleanly
  CHECK: bun run --filter @inkade/core --filter @inkade/db typecheck && bun -e 'console.log("M2_G5_CORE_DB_TYPECHECK_OK")'
  EXPECT: M2_G5_CORE_DB_TYPECHECK_OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=16e25f5706117eca24f63cf1f299179282f62b8329a8c35c94e8b2106129b696; exit=0; EXPECT=matched; output-sha256=bba157cea52d6333d936c096a5af65fc0255d5ab5432683422c556ef63bb5be9; output-bytes=111; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M2-G6: all @inkade/db unit, migration, concurrency fuzz, and scope pushdown tests succeed
  CHECK: bun test packages/db
  EXPECT: /[1-9]\d* pass[\s\S]*0 fail/
  EVIDENCE: automatic-evidence=v1; definition-sha256=281dbdd312aaf0a51097a061408716ad20fb997cb20de4ece7912eede8a35235; exit=0; EXPECT=matched; output-sha256=5eef073c6f9c0b7995380d0518f78775703d3dada73e47609879537b8f1eb668; output-bytes=20360; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M2-G7: uncached lint on packages/core and packages/db passes and code-health ceilings have zero regression
  CHECK: bun run lint -- packages/core packages/db && bun run scripts/check-code-health.ts --strict --assert-no-ceiling-increase --base-ref main
  EXPECT: ceiling increase check passed
  EVIDENCE: automatic-evidence=v1; definition-sha256=c6e3285f3b850328107afdba20034430b37397a578b1caeee8cc6a9c3537bc60; exit=0; EXPECT=matched; output-sha256=23ecb7f891ad75d9eea58e9a8f8488624d7132f29958bb7c2a0bb3755b5df093; output-bytes=5067; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M2-G8: db mutation testing on scope-pushdown and task.repo passes and gate-integrity passes
  CHECK: bun run test:mutation -- --mutate packages/db/src/repositories/sqlite/scope-pushdown.ts,packages/db/src/repositories/sqlite/task.repo.ts && bun run check:gate-integrity
  EXPECT: [check:gate-integrity] PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=e8677eb71da72ec3db3ec29a53ba5df2a326477cd0cf5875584ea5fc9ead9f14; exit=0; EXPECT=matched; output-sha256=c60f78b9e2a4794c18a050f6fa610a45236fc0ffdb9e9408751fb1100f9b7f24; output-bytes=1025; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M2-G9: Independent Read-Only Audit #1 (G6) signed off with 0 P0 and 0 P1 findings
  CHECK: bun -e 'import { readFileSync } from "node:fs"; const t = readFileSync("/Users/euanguo/.bb/thread-storage/thr_3ihg34viav/m2-audit-1.md", "utf8"); if (!t.includes("VERDICT: PASS (0 P0, 0 P1)")) { console.error("Audit #1 missing PASS verdict"); process.exit(1); } console.log("M2_G9_AUDIT_1_PASS");'
  EXPECT: M2_G9_AUDIT_1_PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=6ca2808d02be19ae9a261b2096d3f17534a6e3c535514413dcab8e4d79459346; exit=0; EXPECT=matched; output-sha256=004736d24cd0a17095ca9dd960557f2410ca60f975cd6d3128792917e0cec7ff; output-bytes=19; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries


## M3 · @inkade/sync-engine + @inkade/sdk + @inkade/ade-kit + @inkade/cli + TLA+ TLC

- [x] M3-G1: zero legacy sync/highlight/task/wake-v1 symbols or deleted files remain inside packages/sync-engine, packages/sdk, packages/ade-kit, and packages/cli
  CHECK: bun -e 'import { existsSync } from "node:fs"; import { spawnSync } from "node:child_process"; const bannedFiles = ["packages/sdk/src/resources/highlights.ts", "packages/sdk/src/react/queries/workspace-highlights.ts", "packages/sdk/src/react/mutations/highlights.ts", "packages/sdk/src/react/sync/local-first-highlights.ts", "packages/sdk/src/react/sync/local-first-highlight-comments.ts"]; for (const f of bannedFiles) if (existsSync(f)) { console.error("Banned file exists:", f); process.exit(1); } const rg = spawnSync("rg", ["-n", "-e", "\\ballowedKinds\\b", "-e", "tasks_inbox", "-e", "\\bTaskTargetId\\b", "-e", "\\bDocumentTaskRecord\\b", "-e", "\\bTASK_SOURCE_ENGINES\\b", "-e", "\\bHighlightId\\b", "-e", "\\bdocument_highlight\\b", "-e", "\\bhighlight_comment\\b", "-e", "markdown_task\\.patch", "-e", "attachment\\.bind_document", "-e", "inkade\\.wake\\.v1", "-e", "\\[entityType\\+documentId\\]", "packages/sync-engine/src/", "packages/sdk/src/", "packages/ade-kit/src/", "packages/cli/src/"], { encoding: "utf8" }); if (rg.status === 0 && rg.stdout.trim().length > 0) { console.error("Legacy matches:\n" + rg.stdout); process.exit(1); } console.log("M3_G1_ZERO_LEGACY_VERIFIED");'
  EXPECT: M3_G1_ZERO_LEGACY_VERIFIED
  EVIDENCE: automatic-evidence=v1; definition-sha256=8f973b69ca8b34a95e578d855e8a0db83966ce2b4ac02c20a8fe7e04deb51053; exit=0; EXPECT=matched; output-sha256=2cf517f13c4c6aab449388fb0b44c4e099d3fd8d1bb37210d86e32ccd1652389; output-bytes=27; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M3-G2: check:persisted-shape passes cleanly in v2 mode across Drizzle SQL, Dexie version(2), and SQLite sync schemas
  CHECK: bun run check:persisted-shape
  EXPECT: [check:persisted-shape] PASS (phase=v2
  EVIDENCE: automatic-evidence=v1; definition-sha256=cdc370d9b1d0853fabb29eb803d372cb2028ef66d217d7d096c360fd86d944d2; exit=0; EXPECT=matched; output-sha256=f25285f8c9660308fc6ef033ceea041ec37581bb714b5c5cbfc41a2840a444ec; output-bytes=159; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M3-G3: @inkade/core, @inkade/db, @inkade/sync-engine, @inkade/sdk, @inkade/ade-kit, and @inkade/cli pass TypeScript typecheck cleanly
  CHECK: bun run --filter @inkade/core --filter @inkade/db --filter @inkade/sync-engine --filter @inkade/sdk --filter @inkade/ade-kit --filter @inkade/cli typecheck && bun -e 'console.log("M3_G3_TYPECHECK_OK")'
  EXPECT: M3_G3_TYPECHECK_OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=5f745f5750ca0918ca8ddfd8affb11ca7ff69d8abd6f76cad23ffdcc3057e34f; exit=0; EXPECT=matched; output-sha256=9cf83e86b470367e4e42745a71182a87ffc2df7863b80e222ed658c839d9a27e; output-bytes=283; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M3-G4: all unit, three-store parity, and property-based tests in packages/sync-engine, packages/sdk, packages/ade-kit, and packages/cli pass
  CHECK: bun test packages/sync-engine packages/sdk packages/ade-kit packages/cli
  EXPECT: /[1-9]\d* pass[\s\S]*0 fail/
  EVIDENCE: automatic-evidence=v1; definition-sha256=8f99ae07a8829fb6322bbd0d3de176b4f1f0709b3d616197ff66aec9c5b80104; exit=0; EXPECT=matched; output-sha256=65b6f099ae4948b057b19295fc2f8b94ffb444c5289da95d7a3dad4752160f72; output-bytes=73153; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M3-G5: upgraded TLA+ SyncProtocol model with ScopedEntity, NoRevokedScopedEntityAfterSteadyPull, and NoCvrRootOmissionLeak passes TLC with 0 violations
  CHECK: /Users/euanguo/.bb/runtime/global-skills/8be358b06c1ef85d51629a9533cc20b1129dc0a9fb888eeecf3b71620e063391/skills/statechart/scripts/statechart .agents/skills/verify-sync-protocol/spec/SyncProtocol.tla --config .agents/skills/verify-sync-protocol/spec/SyncProtocol.cfg --view .agents/skills/verify-sync-protocol/spec/SyncProtocol.view.mjs --out /Users/euanguo/.bb/thread-storage/thr_3ihg34viav/tlc-m3-run && bun -e 'import { readFileSync } from "node:fs"; const t = readFileSync(".agents/skills/verify-sync-protocol/spec/SyncProtocol.tla", "utf8"); for (const sym of ["ScopedEntity", "NoRevokedScopedEntityAfterSteadyPull", "NoCvrRootOmissionLeak"]) { if (!t.includes(sym)) { console.error("Missing TLA+ symbol:", sym); process.exit(1); } } console.log("M3_G5_TLC_ZERO_VIOLATIONS");'
  EXPECT: M3_G5_TLC_ZERO_VIOLATIONS
  EVIDENCE: automatic-evidence=v1; definition-sha256=10a1d4a1f19e59113fbf7a31541a5e1a6d57d3d4227f6a72d65384d13982a9dd; exit=0; EXPECT=matched; output-sha256=00202da18d1a08f2446f555564e1a8d153edfc1af409509d41a84f819cb92d65; output-bytes=472; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M3-G6: check:deps, check:tag-sites, and check:ownership pass cleanly
  CHECK: bun run check:deps && bun run check:tag-sites && bun run check:ownership
  EXPECT: [check:ownership] PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=bc27e8e0c6f9138ab66b9f8b2acfc4c2da96a8df2640873d094204d5474c1e90; exit=0; EXPECT=matched; output-sha256=01c7d5220a2864fc2877ab27e1ad8ad9d2a50644853cee0db7d81bc924166c27; output-bytes=415; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M3-G7: uncached lint on M3 packages passes and code-health ceilings have zero regression
  CHECK: bun run lint -- packages/sync-engine packages/sdk packages/ade-kit packages/cli && bun run scripts/check-code-health.ts --strict --assert-no-ceiling-increase --base-ref main
  EXPECT: ceiling increase check passed
  EVIDENCE: automatic-evidence=v1; definition-sha256=c7018a1b603a0aea672b39ecc1d591c0d91d44febf9065a5c28abc0a8f6e5b50; exit=0; EXPECT=matched; output-sha256=7d8c60bb0d8f691c164a09c86792a9cafb5542cb096ba7cb68621f963eeef6c4; output-bytes=5105; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M3-G8: sync-engine mutation testing (partitioner, dependency-graph, replica-consistency) and gate-integrity pass cleanly
  CHECK: bun run test:mutation -- --mutate packages/sync-engine/src/core/partitioner.ts,packages/sync-engine/src/core/dependency-graph.ts,packages/sync-engine/src/core/replica-consistency.ts && bun run check:gate-integrity
  EXPECT: [check:gate-integrity] PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=fc7bc0072480eefeef81d3b62dbf0fcc6029e7a0cd4e13666e9e7f7db514a2e1; exit=0; EXPECT=matched; output-sha256=ac1e35681422ac9fe2b8d638eab4f8185eedc9738f6be2a93b3fa9337b4e9ec5; output-bytes=1374; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M3-G9: Independent Read-Only Audit #2 (G6) signed off with 0 P0 and 0 P1 findings
  CHECK: bun -e 'import { readFileSync } from "node:fs"; const t = readFileSync("/Users/euanguo/.bb/thread-storage/thr_3ihg34viav/m3-audit-2.md", "utf8"); if (!t.includes("VERDICT: PASS (0 P0, 0 P1)")) { console.error("Audit #2 missing PASS verdict"); process.exit(1); } console.log("M3_G9_AUDIT_2_PASS");'
  EXPECT: M3_G9_AUDIT_2_PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=89a1fa0f00fe06cd8903d48dd729335dde8991e7da6699d8c4bf077bc0f3c833; exit=0; EXPECT=matched; output-sha256=42bd7f1876ab2e80c318e26e4ec1109526bb204e226d0bd5ca3a57b8e97ff7d0; output-bytes=19; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries


## M4 · apps/server Entity-Agnostic Services, AI Security, Sync Server & MCP V2.5

- [x] M4-G1: zero legacy server files, legacy symbols, or emoji task serializers remain inside apps/server/src
  CHECK: bun -e 'import { existsSync } from "node:fs"; import { spawnSync } from "node:child_process"; const bannedFiles = ["apps/server/src/services/highlight-service.ts", "apps/server/src/routes/v1/highlights.ts", "apps/server/src/services/task/markdown-adapter.ts", "apps/server/src/services/task/markdown-patch.ts", "apps/server/src/services/task/outline-adapter.ts", "apps/server/src/services/sync/sync-push-highlight-entities.ts", "apps/server/src/mcp/handlers/highlights.ts"]; for (const f of bannedFiles) if (existsSync(f)) { console.error("Banned file exists:", f); process.exit(1); } const rg = spawnSync("rg", ["-n", "-e", "\\ballowedKinds\\b", "-e", "tasks_inbox", "-e", "\\bTaskTargetId\\b", "-e", "\\bDocumentTaskRecord\\b", "-e", "\\bTASK_SOURCE_ENGINES\\b", "-e", "\\bHighlightId\\b", "-e", "\\bdocument_highlight\\b", "-e", "\\bhighlight_comment\\b", "-e", "markdown_task\\.patch", "-e", "attachment\\.bind_document", "-e", "inkade\\.wake\\.v1", "-e", "getOrCreateTasksInboxDocumentOp", "-e", "taskMetadataSuffix", "apps/server/src/"], { encoding: "utf8" }); if (rg.status === 0 && rg.stdout.trim().length > 0) { console.error("Legacy matches:\n" + rg.stdout); process.exit(1); } console.log("M4_G1_SERVER_ZERO_LEGACY_VERIFIED");'
  EXPECT: M4_G1_SERVER_ZERO_LEGACY_VERIFIED
  EVIDENCE: automatic-evidence=v1; definition-sha256=162ecaf12b9fd3d11d3e1d5670c4e23ad85238e3760b2eed7dfc5567fd705535; exit=0; EXPECT=matched; output-sha256=402d85368e35bc0ec85db3ce39a1c54e170840882a7afbea389193cbfdc2a7d1; output-bytes=34; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M4-G2: check:mcp-ssot and check:production-wiring pass cleanly on V2.5 MCP handlers and server wiring
  CHECK: bun run check:mcp-ssot && bun run check:production-wiring
  EXPECT: [check:production-wiring] PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=f9eee6229a21c4e3a9893d7d323a5f69864894a405ab9a461c88d0ff34d1ab77; exit=0; EXPECT=matched; output-sha256=2a81417fc9a64d5741301d1a89dcc4c0d08b890b3030b4358edc25e98f2ee13d; output-bytes=246; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M4-G3: check:serializers passes with zero legacy serializer or memory-pagination allowlists in kernel-gate-config.json
  CHECK: bun run check:serializers && bun -e 'import { readFileSync } from "node:fs"; const cfg = JSON.parse(readFileSync("scripts/kernel-gate-config.json", "utf8")); if (cfg.phase !== "v2" || cfg.legacySerializerAllowlist.length !== 0 || cfg.legacyMemoryPaginationAllowlist.length !== 0) { console.error("Non-empty allowlists:", cfg); process.exit(1); } console.log("M4_G3_ALLOWLISTS_ZEROED");'
  EXPECT: M4_G3_ALLOWLISTS_ZEROED
  EVIDENCE: automatic-evidence=v1; definition-sha256=86484b1ca4add43eecee21ac90f2dadceacb5270b0c507f44370df71656beadc; exit=0; EXPECT=matched; output-sha256=beaf0507061e84a5ad692eb2ea4f9e281bfef5b652a1bb9c8e2bbf50a308b503; output-bytes=172; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M4-G4: all backend/SDK packages and @inkade/server pass TypeScript typecheck cleanly
  CHECK: bun run --filter @inkade/core --filter @inkade/db --filter @inkade/sync-engine --filter @inkade/sdk --filter @inkade/ade-kit --filter @inkade/cli --filter @inkade/server typecheck && bun -e 'console.log("M4_G4_SERVER_TYPECHECK_OK")'
  EXPECT: M4_G4_SERVER_TYPECHECK_OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=a974382280dda662da07771202fd8cc780e6681b93bc96ba1490d3247e680df9; exit=0; EXPECT=matched; output-sha256=022ee61510f11f05b469adc2ae8abd536d1c6fb1714da5635acdb0a63a5ec535; output-bytes=335; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M4-G5: full apps/server unit, security permission-matrix, AI anti-poisoning, sync, MCP V2.5, and SQL cursor pagination tests pass
  CHECK: bun test apps/server
  EXPECT: /[1-9]\d* pass[\s\S]*0 fail/
  EVIDENCE: automatic-evidence=v1; definition-sha256=b00142f60a0109908ba4fd7ecb576cfa73073593667a6db4dea2b6f7c2e4cfd6; exit=0; EXPECT=matched; output-sha256=43ea85a46c37d5051ccb808933475bba6eea36340b1133a876716f7dc6cd4eea; output-bytes=96848; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M4-G6: check:deps, check:tag-sites, check:ownership, check:orphans, check:fts-schema, and check:persisted-shape all pass
  CHECK: bun run check:deps && bun run check:tag-sites && bun run check:ownership && bun run check:orphans && bun run check:fts-schema && bun run check:persisted-shape
  EXPECT: [check:persisted-shape] PASS (phase=v2
  EVIDENCE: automatic-evidence=v1; definition-sha256=fd99ca826684c595988f8738f3ce833ef2d270368a1db56e1e049447ad1e156b; exit=0; EXPECT=matched; output-sha256=65ede16f87ad3cebfac5dcdbce33da91296a3f46efc3a0342f22e44b87e58d66; output-bytes=977; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M4-G7: uncached lint on apps/server (with no-memory-pagination allowlist empty) passes and code-health ceilings have zero regression
  CHECK: bun run lint -- apps/server && bun run scripts/check-code-health.ts --strict --assert-no-ceiling-increase --base-ref main
  EXPECT: ceiling increase check passed
  EVIDENCE: automatic-evidence=v1; definition-sha256=8444240635ad65cc436114f7e2a849bc9af78a56586e646235d820122d6d38f7; exit=0; EXPECT=matched; output-sha256=248f2f69406bc66f84a7e9102bdb13754f347e2b38681a051bc84a017ee76425; output-bytes=5040; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M4-G8: server mutation testing targets and gate-integrity pass cleanly
  CHECK: bun run test:mutation -- --mutate apps/server/src/services/scope-guard.ts,apps/server/src/auth/principal.ts,apps/server/src/services/idempotency-service.ts,apps/server/src/services/sync/sync-checksums-service.ts,apps/server/src/routes/validation.ts && bun run check:gate-integrity
  EXPECT: [check:gate-integrity] PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=7853a9ae049e1f1b11abc88751d10a6ac2bbe6dc668f2597c63a4985b8bfbd8c; exit=0; EXPECT=matched; output-sha256=d77b2ab62c7a9f17a54df498025d2660e6805e2a43843e5565a2b401201cd9d8; output-bytes=1710; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M4-G9: Independent Read-Only Audit #3 (G6) signed off with 0 P0 and 0 P1 findings
  CHECK: bun -e 'import { readFileSync } from "node:fs"; const t = readFileSync("/Users/euanguo/.bb/thread-storage/thr_3ihg34viav/m4-audit-3.md", "utf8"); if (!t.includes("VERDICT: PASS (0 P0, 0 P1)")) { console.error("Audit #3 missing PASS verdict"); process.exit(1); } console.log("M4_G9_AUDIT_3_PASS");'
  EXPECT: M4_G9_AUDIT_3_PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=27513ea4af1ccd3acf9e49c816fe199da862ec29dc3afa404d75269cec667fe1; exit=0; EXPECT=matched; output-sha256=cb4820489a3743b305672fbfbe698598c483cf1a4fe6e871883970050ec127d4; output-bytes=19; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries


## M5 · @inkade/editor Fenced TaskEmbed, EntityComments Marginalia & Agent Mention

- [x] M5-G1: zero legacy highlight/task contract symbols remain inside packages/editor/src
  CHECK: bun -e 'import { spawnSync } from "node:child_process"; const rg = spawnSync("rg", ["-n", "-e", "\\bDocumentHighlight\\b", "-e", "\\bHighlightId\\b", "-e", "\\bHighlightComment\\b", "-e", "\\basHighlightId\\b", "-e", "\\bSendHighlightToAgentResult\\b", "-e", "\\bBatchSendHighlightsMode\\b", "-e", "\\bTaskTargetId\\b", "-e", "\\bDocumentTaskRecord\\b", "-e", "\\bTASK_SOURCE_ENGINES\\b", "-e", "\\ballowedKinds\\b", "-e", "tasks_inbox", "-e", "markdown_task\\.patch", "packages/editor/src/"], { encoding: "utf8" }); if (rg.status === 0 && rg.stdout.trim().length > 0) { console.error("Legacy editor matches:\n" + rg.stdout); process.exit(1); } console.log("M5_G1_EDITOR_ZERO_LEGACY_VERIFIED");'
  EXPECT: M5_G1_EDITOR_ZERO_LEGACY_VERIFIED
  EVIDENCE: automatic-evidence=v1; definition-sha256=04c2bce4b439030185db926a1423935caa18d36ae681894ec8bd00b1544e11b6; exit=0; EXPECT=matched; output-sha256=d17c66c96dae20f66b461665085ba61a92aed22716c253bf65003327bebc9494; output-bytes=34; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M5-G2: @inkade/editor/task-embed subpath exists with fenced inkade-task extension, zero datepicker imports, checklist promote, and passing fast-check roundtrip PBT
  CHECK: bun -e 'import { readFileSync, existsSync } from "node:fs"; const pkg = JSON.parse(readFileSync("packages/editor/package.json", "utf8")); if (!pkg.exports?.["./task-embed"]) { console.error("Missing ./task-embed export"); process.exit(1); } if (!existsSync("packages/editor/src/task-embed/index.ts")) { console.error("Missing task-embed/index.ts"); process.exit(1); }' && bun test packages/editor/src/task-embed/
  EXPECT: /[1-9]\d* pass[\s\S]*0 fail/
  EVIDENCE: automatic-evidence=v1; definition-sha256=6e02382f37eb373ac335ed965d2282fde023575f42b6d04c836e0238603c74f1; exit=0; EXPECT=matched; output-sha256=ccc2e7c12e1772f8720f6aa8ef7461bebb13a72602830e7af38d94289d6e4c88; output-bytes=1362; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M5-G3: Marginalia 1000-case anchor roundtrip test and entity_comments/agent-mention migration tests pass
  CHECK: bun test packages/editor/src/article/extensions/highlights-decoration-rebuild.test.ts packages/editor/src/core/MarginaliaOverlay.test.ts packages/editor/src/core/MarginaliaInlinePopover.test.tsx packages/editor/src/core/marginalia-anchor-roundtrip.test.ts
  EXPECT: /[1-9]\d* pass[\s\S]*0 fail/
  EVIDENCE: automatic-evidence=v1; definition-sha256=7c889034371fed9f0ed6af9a573973651c865108d646b40733efebabde20a7b3; exit=0; EXPECT=matched; output-sha256=a1184be2b4ea6d8e3139f0439d1ab679a1a877fbfaf19fe4553db245cbacb4c3; output-bytes=3559; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M5-G4: all workspace packages (./packages/* including @inkade/editor) and @inkade/server pass TypeScript typecheck cleanly
  CHECK: bun run --filter './packages/*' --filter @inkade/server typecheck && bun -e 'console.log("M5_G4_WORKSPACE_TYPECHECK_OK")'
  EXPECT: M5_G4_WORKSPACE_TYPECHECK_OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=c3696be2f606e6cb701f955d0855f5e97a222766ab7d8e2ab8c7b940b6d624cc; exit=0; EXPECT=matched; output-sha256=f9a65342bd02e763eca5287da99bdff55ea20fc505f97f976a32316fb1441e67; output-bytes=518; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M5-G5: full packages/editor unit, markdown roundtrip, property, and marginalia test suite passes
  CHECK: bun test packages/editor
  EXPECT: /[1-9]\d* pass[\s\S]*0 fail/
  EVIDENCE: automatic-evidence=v1; definition-sha256=4c21073722e5031474608929e2adc6b5385430b924dc75e3e2ffc6b5905a9522; exit=0; EXPECT=matched; output-sha256=4ec94cef025b23891f366e0e9c3da66f55afa406240cd783c942fb011b5fab87; output-bytes=58650; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M5-G6: check:serializers, check:i18n, check:deps, check:ownership, check:icons, check:motion, check:css-tokens, and check:test-hygiene all pass
  CHECK: bun run check:serializers && bun run check:i18n && bun run check:deps && bun run check:ownership && bun run check:icons && bun run check:motion && bun run check:css-tokens && bun run check:test-hygiene
  EXPECT: [check:test-hygiene] PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=12f39e7bd351ffff1abdd30f9614cfa3af921f9f45feae8509da592254b01e9d; exit=0; EXPECT=matched; output-sha256=ac5bf2bbf0fbf408ef214238f388f212af5dcdcff2a0073932697d7d9fbb1a66; output-bytes=1312; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M5-G7: uncached lint on packages/editor and packages/i18n passes and code-health ceilings have zero regression
  CHECK: bun run lint -- packages/editor packages/i18n && bun run scripts/check-code-health.ts --strict --assert-no-ceiling-increase --base-ref main
  EXPECT: ceiling increase check passed
  EVIDENCE: automatic-evidence=v1; definition-sha256=63848aafc1e98c5e5e941ff04a2105d5be6ca5209999c97e6faaa7b359c5ad06; exit=0; EXPECT=matched; output-sha256=205e46d1598077f198fe9f99e590a0856e0ceedccbdb89a24556413f9b615188; output-bytes=5057; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries


## M6 · apps/web & packages/ui Enterprise Kernel V2

- [x] M6-G1: zero legacy highlight/task/scope symbols remain inside apps/web/src and packages/ui/src
  CHECK: bun -e 'import { spawnSync } from "node:child_process"; const rg = spawnSync("rg", ["-n", "-e", "\\bDocumentHighlight\\b", "-e", "\\bHighlightId\\b", "-e", "\\bHighlightComment\\b", "-e", "\\basHighlightId\\b", "-e", "\\bWorkspaceHighlightItem\\b", "-e", "\\bSendHighlightToAgentResult\\b", "-e", "\\bBatchSendHighlightsMode\\b", "-e", "\\bTaskTargetId\\b", "-e", "\\bDocumentTaskRecord\\b", "-e", "\\bWorkspaceTaskItem\\b", "-e", "\\bTASK_SOURCE_ENGINES\\b", "-e", "\\bTaskSourceEngine\\b", "-e", "\\btaskSourceEngineSchema\\b", "-e", "\\ballowedKinds\\b", "-e", "tasks_inbox", "-e", "markdown_task\\.patch", "apps/web/src/", "packages/ui/src/"], { encoding: "utf8" }); if (rg.status === 0 && rg.stdout.trim().length > 0) { console.error("Legacy web/ui matches:\n" + rg.stdout); process.exit(1); } console.log("M6_G1_WEB_UI_ZERO_LEGACY_VERIFIED");'
  EXPECT: M6_G1_WEB_UI_ZERO_LEGACY_VERIFIED
  EVIDENCE: automatic-evidence=v1; definition-sha256=8881f96e988220747dddd82d5525d5243e7aadaeb2457de04f25c9806a2765e1; exit=0; EXPECT=matched; output-sha256=d59afaa349fe598c20f802ca00787763b015cc319ae1e800137129e67e3f2491; output-bytes=34; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M6-G2: first-class Projects & Tasks routes and feature modules are wired into apps/web router
  CHECK: bun -e 'import { readFileSync, existsSync } from "node:fs"; const router = readFileSync("apps/web/src/router.tsx", "utf8"); const views = readFileSync("apps/web/src/router/route-views.tsx", "utf8"); if (!router.includes("/projects") || !router.includes("$projectId")) { console.error("Missing /projects routes in router.tsx"); process.exit(1); } if (!views.includes("features/projects/") || !existsSync("apps/web/src/features/projects/ProjectsView.tsx") || !existsSync("apps/web/src/features/projects/ProjectDetailView.tsx")) { console.error("Missing projects views wiring"); process.exit(1); } console.log("M6_G2_PROJECTS_ROUTES_WIRED");'
  EXPECT: M6_G2_PROJECTS_ROUTES_WIRED
  EVIDENCE: automatic-evidence=v1; definition-sha256=4c10461a60596b1ebe1c5a4c98672f4401f1cf155eee11c45a94f40cfc7c44ad; exit=0; EXPECT=matched; output-sha256=2d03618c3ec1f94244d9781db09447887a53f645f32ec55b05238aefbf0a62cd; output-bytes=28; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M6-G3: all upstream packages, @inkade/server, and @inkade/web pass TypeScript typecheck cleanly
  CHECK: bun run --filter './packages/*' --filter @inkade/server --filter @inkade/web typecheck && bun -e 'console.log("M6_G3_WEB_TYPECHECK_OK")'
  EXPECT: M6_G3_WEB_TYPECHECK_OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=857b3bc9e85458182486c1ff89c6406f3fc79b4ffc52022053a213dbe95aa16c; exit=0; EXPECT=matched; output-sha256=01cc4126321e38e16807cd92f6245c148bdda9f4bb40c756444bdcb7880bf74a; output-bytes=554; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M6-G4: production Web bundle builds cleanly and passes dynamic bundle budget accident guardrails
  CHECK: bun run build:web && bun run scripts/check-web-bundle-budget.ts && bun -e 'console.log("M6_G4_WEB_BUNDLE_OK")'
  EXPECT: M6_G4_WEB_BUNDLE_OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=51b1f68fe3ae31db73defd4f198a91e2a8579c936b9fdfa4aa9eff29d681c67f; exit=0; EXPECT=matched; output-sha256=ac464e4106cf214f10506a7204028bbf7ffe24c4bd205df990be9c7cca0a233d; output-bytes=61606; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M6-G5: full apps/web and packages/ui unit/component test suites pass with zero failures
  CHECK: bun test apps/web packages/ui
  EXPECT: /[1-9]\d* pass[\s\S]*0 fail/
  EVIDENCE: automatic-evidence=v1; definition-sha256=c0e91f95fa842697f3fab7ccde945f141019905e50e3fb66a6d44ce2df0ceae9; exit=0; EXPECT=matched; output-sha256=eea66bea41ea0dbf56a667c19d3912bae6ee7a9d883c0d840c4535d17a31ea14; output-bytes=903557; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M6-G6: check:i18n, check:icons, check:motion, check:css-tokens, check:deps, check:ownership, check:tag-sites, check:production-wiring, and check:test-hygiene all pass
  CHECK: bun run check:i18n && bun run check:icons && bun run check:motion && bun run check:css-tokens && bun run check:deps && bun run check:ownership && bun run check:tag-sites && bun run check:production-wiring && bun run check:test-hygiene
  EXPECT: [check:test-hygiene] PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=0bab13afe1e8c4e4d7c853e42d38a41d02841a135a5671da4304a5573872cb66; exit=0; EXPECT=matched; output-sha256=236d3fbbb870c14f339c59f92af3292d0e7bf13dff89bba401168cce3cea821a; output-bytes=1414; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M6-G7: uncached lint on apps/web, packages/ui, and packages/i18n passes and code-health ceilings have zero regression
  CHECK: bun run lint -- apps/web packages/ui packages/i18n && bun run scripts/check-code-health.ts --strict --assert-no-ceiling-increase --base-ref main
  EXPECT: ceiling increase check passed
  EVIDENCE: automatic-evidence=v1; definition-sha256=fc75d1dbc738163e8a7371f7ad94d9738fa9e0af0676db659e7930c16a3e203e; exit=0; EXPECT=matched; output-sha256=239193c11928307d4d87883b53b6e95db85d8755e784caf55ff969e7850892f1; output-bytes=5057; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries


## M7 · apps/mobile, apps/clipper & apps/desktop Full Cross-Platform Convergence

- [x] M7-G1: zero legacy highlight/task/scope/attachment symbols remain inside apps/mobile, apps/clipper/src, packages/clipper-core/src, and apps/desktop/src
  CHECK: bun -e 'import { spawnSync } from "node:child_process"; const rg = spawnSync("rg", ["-n", "-e", "\\bDocumentHighlight\\b", "-e", "\\bHighlightId\\b", "-e", "\\bHighlightComment\\b", "-e", "\\basHighlightId\\b", "-e", "\\bWorkspaceHighlightItem\\b", "-e", "\\bTaskTargetId\\b", "-e", "\\bDocumentTaskRecord\\b", "-e", "\\bWorkspaceTaskItem\\b", "-e", "\\bTASK_SOURCE_ENGINES\\b", "-e", "\\bTaskSourceEngine\\b", "-e", "\\ballowedKinds\\b", "-e", "tasks_inbox", "-e", "markdown_task\\.patch", "-e", "attachment\\.bind_document", "apps/mobile/app/", "apps/mobile/src/", "apps/clipper/src/", "packages/clipper-core/src/", "apps/desktop/src/"], { encoding: "utf8" }); if (rg.status === 0 && rg.stdout.trim().length > 0) { console.error("Legacy M7 matches:\n" + rg.stdout); process.exit(1); } console.log("M7_G1_CROSS_PLATFORM_ZERO_LEGACY_VERIFIED");'
  EXPECT: M7_G1_CROSS_PLATFORM_ZERO_LEGACY_VERIFIED
  EVIDENCE: automatic-evidence=v1; definition-sha256=8558fc20f05717e9ac78cd70a4103977a8063870b25915f989a28c612253dc1e; exit=0; EXPECT=matched; output-sha256=633295b2ae45a9f0f58701ff857feeec230f0efb0e4b18cc8f0f62567fe5e5e5; output-bytes=42; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M7-G2: mobile-editor Vite config isolates TaskEmbed via VIRTUAL_NOOP_TASK_EMBED, bans vendor-datepicker, uses 7.00 MiB advisory / 8.50 MiB hard ceiling, and builds + syncs with SHA-256 parity
  CHECK: bun -e 'import { readFileSync } from "node:fs"; const vite = readFileSync("apps/web/vite.mobile-editor.config.ts", "utf8"); const contract = readFileSync("apps/mobile/scripts/mobile-editor-bundle-contract.ts", "utf8"); if (!vite.includes("VIRTUAL_NOOP_TASK_EMBED")) { console.error("Missing VIRTUAL_NOOP_TASK_EMBED"); process.exit(1); } if (!contract.includes("vendor-datepicker") || !contract.includes("8.5")) { console.error("Missing vendor-datepicker ban or 8.50 MiB ceiling"); process.exit(1); }' && bun run build:mobile-editor && bun run --cwd apps/mobile sync:web-dist && bun -e 'console.log("M7_G2_MOBILE_EDITOR_SYNC_OK")'
  EXPECT: M7_G2_MOBILE_EDITOR_SYNC_OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=21521d5adc9180cab6291055b778f99b1fae1f1b399e952dba2b9b159792f526; exit=0; EXPECT=matched; output-sha256=8e806b54c735b4d69de5a95e57cfc9f10840790ed1bfc0fd4f5d5fc28336086a; output-bytes=12897; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M7-G3: apps/clipper builds cleanly and passes verify-bundles.ts budgets (<= 15 KB / <= 650 KB / <= 1250 KB) with per-chunk attribution
  CHECK: bun run --cwd apps/clipper build && bun run apps/clipper/scripts/verify-bundles.ts && bun -e 'console.log("M7_G3_CLIPPER_BUNDLES_OK")'
  EXPECT: M7_G3_CLIPPER_BUNDLES_OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=a6c18c6dae935c7d3c009675ff08e8f13bfa8a5c38deb16f12dd0e220c335d32; exit=0; EXPECT=matched; output-sha256=292d5e4b6925437837ccb81161ea073c21d46137e2969489cc3545b7d367544b; output-bytes=2880; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M7-G4: all 15 monorepo workspaces and scripts pass TypeScript typecheck cleanly
  CHECK: bun run --filter '*' typecheck && bunx tsc -p tsconfig.scripts.json --noEmit && bun -e 'console.log("M7_G4_ALL_WORKSPACES_TYPECHECK_OK")'
  EXPECT: M7_G4_ALL_WORKSPACES_TYPECHECK_OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=997f70d5a28edf4d33eb1456cb5385af34b90386410bda5bf081fb5a898da98c; exit=0; EXPECT=matched; output-sha256=6a5ca3dac7cfa40fd858a1f4a318d6db4af037f2573aed2466ccb1d4d785b97f; output-bytes=702; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M7-G5: full apps/mobile, apps/clipper, packages/clipper-core, and apps/desktop unit test suites pass with zero failures
  CHECK: bun test apps/mobile apps/clipper packages/clipper-core apps/desktop
  EXPECT: /[1-9]\d* pass[\s\S]*0 fail/
  EVIDENCE: automatic-evidence=v1; definition-sha256=1a1790e3e4cc5bdf33dd76c20423a2c0da37c169775e08eec1663ad99311d4ac; exit=0; EXPECT=matched; output-sha256=a06de20b40911c1ad5a6296625835965390df15172a7c81a049d8de84fe8a666; output-bytes=90331; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M7-G6: all static architecture, security, i18n, icon, motion, css, ownership, tag-sites, serializer, persisted-shape, orphan, fts, mcp-ssot, and gate-integrity checks pass
  CHECK: bun run check:licenses && bun run check:i18n && bun run check:icons && bun run check:motion && bun run check:css-tokens && bun run check:deps && bun run check:ownership && bun run check:tag-sites && bun run check:production-wiring && bun run check:test-hygiene && bun run check:serializers && bun run check:persisted-shape && bun run check:orphans && bun run check:fts-schema && bun run check:mcp-ssot && bun run check:gate-integrity
  EXPECT: [check:gate-integrity] PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=4b6198c954ef8a15d086280d6cb770c6cd9479d8c3e33f94a23915183e8ec4e4; exit=0; EXPECT=matched; output-sha256=e070ce7d3bd42a92668974fed624d870b14c3027ee16342f1b7f370893af3dc3; output-bytes=2454; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M7-G7: uncached lint across M7 workspaces and strict code-health baseline pass cleanly
  CHECK: bun run lint -- apps/mobile apps/clipper packages/clipper-core apps/desktop apps/web/vite.mobile-editor.config.ts packages/i18n && bun run scripts/check-code-health.ts --strict --assert-no-ceiling-increase --base-ref main
  EXPECT: ceiling increase check passed
  EVIDENCE: automatic-evidence=v1; definition-sha256=77a07a410dcd594c2d7d68e7470f64f1ca2c1f8637a6427ee8f3203188272b28; exit=0; EXPECT=matched; output-sha256=947b1e46bc7e70c9639fa5778b8ea91774b912f6f1b92b015297a222d7c9b8c7; output-bytes=5142; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M7-G8: production builds (web, plugins, clipper, mobile-editor) and check:artifacts SHA-256 parity pass cleanly
  CHECK: bun run build:web && bun run build:plugins && bun run check:artifacts && bun -e 'console.log("M7_G8_ARTIFACTS_PARITY_OK")'
  EXPECT: M7_G8_ARTIFACTS_PARITY_OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=a934b9a87dfcf3715893c7e152e2673d364adbe2c82ea25416c6779095e5d601; exit=0; EXPECT=matched; output-sha256=6c1a2d9fc59185fdddce5e64e8c7ad4c4aea8bdfcca967bb15cf95ba5420f0a3; output-bytes=62028; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries


## M8 · Zero-Legacy Kill List, Full E2E, Coverage Lift, Docs & Independent Audit #4 (G6)

- [x] M8-G1: all four §3 Class 1A-1D Zero-Legacy Kill List scans return zero matches across packages/, apps/, and e2e/
  CHECK: bun -e 'import { spawnSync } from "node:child_process"; const checks = [["1A", ["-e", "\\bdocument_tasks\\b", "-e", "\\bdocument_tags\\b", "-e", "\\bdocument_links\\b", "-e", "\\bdocument_highlights\\b", "-e", "\\bhighlight_comments\\b", "-e", "\\bspace_property_schemas\\b", "-e", "\\bdocument_chunks\\b"]], ["1B", ["-e", "tasks_inbox", "-e", "getOrCreateTasksInboxDocument", "-e", "tasksInbox"]], ["1C", ["-e", "toMarkdownOutlineNode", "-e", "TaskTargetId", "-e", "TASK_SOURCE_ENGINES", "-e", "MarkdownTaskEngineAdapter", "-e", "OutlineTaskEngineAdapter", "-e", "DocumentTaskRecord", "-e", "markdown_task\\.patch", "-e", "taskScheduledDate", "-e", "taskSpawnedNextNodeId"]], ["1D", ["-e", "\\ballowedKinds\\b", "-e", "inkade\\.wake\\.v1", "-e", "attachment\\.bind_document", "-e", "targets tasks, not documents"]]]; for (const [name, args] of checks) { const rg = spawnSync("rg", ["-n", ...args, "packages/", "apps/", "e2e/"], { encoding: "utf8" }); if (rg.status === 0 && rg.stdout.trim().length > 0) { console.error(`Kill List ${name} matches:\n${rg.stdout}`); process.exit(1); } } console.log("M8_G1_FOUR_CLASS_KILL_LIST_ZERO");'
  EXPECT: M8_G1_FOUR_CLASS_KILL_LIST_ZERO
  EVIDENCE: automatic-evidence=v1; definition-sha256=ade25dba49e0d577473f31893a54247086f03514c319184ea5c6b77975c994fd; exit=0; EXPECT=matched; output-sha256=8f3f6fa46e085f6c3d8bf136b2c98f014e3dfa1e5de247fb09c9b4a63e5fb251; output-bytes=32; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M8-G2: full bun run check:static (all static gates including check:knip deadExports <= 75) passes cleanly
  CHECK: bun run check:static && bun -e 'console.log("M8_G2_CHECK_STATIC_ALL_PASS")'
  EXPECT: M8_G2_CHECK_STATIC_ALL_PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=9356cc1c2f79b2c03280a256dc24c8455aac2b0913630cec64d5fb401c5253c5; exit=0; EXPECT=matched; output-sha256=ca4c1a315ea9adf90a31cb76922046295c8f479cb2b13b3ce98d958d22776edd; output-bytes=755; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M8-G3: full bun run typecheck (all 15 workspaces, scripts, e2e, and apps/server/tsconfig.verify.json) passes cleanly
  CHECK: bun run typecheck && bunx tsc -p apps/server/tsconfig.verify.json --noEmit && bun -e 'console.log("M8_G3_FULL_TYPECHECK_PASS")'
  EXPECT: M8_G3_FULL_TYPECHECK_PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=8176d18ff7287e13fa8b5f7fb8c0fa2e1b3b98e94e45abaeae50956021768648; exit=0; EXPECT=matched; output-sha256=cd8221c893589893b2d83392df34a65a268de43bc29694b79948d8a7105c3a97; output-bytes=198; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M8-G4: full uncached bun run lint across entire workspace and strict code-health baseline pass cleanly
  CHECK: bun run lint && bun run scripts/check-code-health.ts --strict --assert-no-ceiling-increase --base-ref main
  EXPECT: ceiling increase check passed
  EVIDENCE: automatic-evidence=v1; definition-sha256=18798ce62f3559aaa01952ec96402ba960b4012d6ab6d634893b8e25cc1bbaf7; exit=0; EXPECT=matched; output-sha256=9f0b93746c1003b9f6befc9366f6952afca421c494d9d2a807875192588c9d9c; output-bytes=5028; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M8-G5: full bun run test (Phase A sharded unit/integration suite + Phase B isolated perf-1000-docs.test.ts) passes cleanly
  CHECK: bun run test && bun -e 'console.log("M8_G5_FULL_TEST_PASS")'
  EXPECT: M8_G5_FULL_TEST_PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=1335ebe4af21a5cc8de7f7b73db7fde83ea1fcecbafbcb00a38ee6d10596cef5; exit=0; EXPECT=matched; output-sha256=6ddf5c1c5dac87eb254ad26e4175f62b5290d6f134854456c110282889cdfd54; output-bytes=1057; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M8-G6: full test coverage and coverage ratchets (incl. required V2 services and lifted >= 65% editor/tasks/projects floors) pass cleanly
  CHECK: bun run test:coverage && bun run check:coverage
  EXPECT: [check:coverage] PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=0467ba242610f0a6914b0c99f60ff45375614e92650e84faaa18abadbd8032ae; exit=0; EXPECT=matched; output-sha256=84d2eb29701c9ec71c2a406e1cadedc0a5909df7a74e5758ae6137840ebeace4; output-bytes=8257; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M8-G7: full mutation testing suite and TLA+ TLC SyncProtocol model verification (0 violations) pass cleanly
  CHECK: bun run test:mutation && /Users/euanguo/.bb/runtime/global-skills/8be358b06c1ef85d51629a9533cc20b1129dc0a9fb888eeecf3b71620e063391/skills/statechart/scripts/statechart .agents/skills/verify-sync-protocol/spec/SyncProtocol.tla --config .agents/skills/verify-sync-protocol/spec/SyncProtocol.cfg --view .agents/skills/verify-sync-protocol/spec/SyncProtocol.view.mjs --out /Users/euanguo/.bb/thread-storage/thr_3ihg34viav/tlc-m8-final && bun -e 'console.log("M8_G7_MUTATION_AND_TLC_PASS")'
  EXPECT: M8_G7_MUTATION_AND_TLC_PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=504f4a49ce40fa0471fc7b6168b623c61b33ca90f29b8702f91ef59214039c31; exit=0; EXPECT=matched; output-sha256=390ee2e7f9b9530320a29421e87efc020d4b88e1526b62275f3aaa2e6c165bb1; output-bytes=9435; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M8-G8: full Playwright E2E suite (including enterprise-kernel.spec.ts, a11y, uiux-craft-gates, layout-craft-gates) passes cleanly
  CHECK: bun run test:e2e && bun -e 'console.log("M8_G8_FULL_E2E_PASS")'
  EXPECT: M8_G8_FULL_E2E_PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=5c59fa3182c33f931cbf2a2853ea9ed14ac667659dd283b7a726fb7bd6636d4b; exit=0; EXPECT=matched; output-sha256=f7cafa9f6bcb4359fa0dff400bdbf771b84f2b17b6ad1411f92b8f7b13a044f2; output-bytes=30073; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M8-G9: full JS/Web/Mobile-Editor/Clipper/CLI/ADE-Plugins artifacts rebuild, check:artifacts SHA-256 parity, and 5/5 FRESH freshness contract (0 stale/partially-stale) pass cleanly
  CHECK: bun run build:web && bun run build:mobile-editor && bun run --cwd apps/mobile sync:web-dist && bun run --cwd apps/clipper build && bun run build:plugins && bun run check:artifacts && bun -e 'import { auditArtifactFreshness } from "./scripts/check-artifacts.ts"; const required = new Set(["web-dist", "clipper-dist", "cli-dist", "ade-plugins", "mobile-web-dist"]); const items = auditArtifactFreshness(); for (const item of items) { if (required.has(item.id) && (item.status !== "fresh" || item.staleFiles > 0)) { console.error(`Required artifact not fresh: ${item.id} (${item.status}): ${item.detail}`); process.exit(1); } if (!required.has(item.id) && (item.status === "stale" || item.status === "partially-stale")) { console.error(`Native artifact stale: ${item.id} (${item.status}): ${item.detail}`); process.exit(1); } } console.log("M8_G9_ARTIFACTS_FRESH_AND_PARITY_PASS");'
  EXPECT: M8_G9_ARTIFACTS_FRESH_AND_PARITY_PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=cbb4b47958b978d1b25a73e822923e8b994d7052f26bcd91c3a0c0f41751e323; exit=0; EXPECT=matched; output-sha256=36042eedbad44205522be308ee76060a24f91ca066d0799e052fd6907ee363f2; output-bytes=75104; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

- [x] M8-G10: Independent Read-Only Audit #4 (G6: full security, TLA+ line mapping, 4-viewport visual QA) signed off with 0 P0 and 0 P1 findings
  CHECK: bun -e 'import { readFileSync } from "node:fs"; const t = readFileSync("/Users/euanguo/.bb/thread-storage/thr_3ihg34viav/m8-audit-4.md", "utf8"); if (!t.includes("VERDICT: PASS (0 P0, 0 P1)")) { console.error("Audit #4 missing PASS verdict"); process.exit(1); } console.log("M8_G10_AUDIT_4_PASS");'
  EXPECT: M8_G10_AUDIT_4_PASS
  EVIDENCE: automatic-evidence=v1; definition-sha256=0b605dea965a48a4924f23e925f242d84f1bf66a48d7cc9ee3f634b0919d211d; exit=0; EXPECT=matched; output-sha256=c1de6948fa6e522c6b56c6a92a7bab393949bba540f0461a5d52566a1e387a47; output-bytes=20; shell=/bin/sh; cwd=/Users/euanguo/Documents/projects/personal/inkade-worktrees/enterprise-kernel-v2; path=204f9a3f3078/30 entries

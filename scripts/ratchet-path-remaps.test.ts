import { describe, expect, test } from "bun:test";
import { auditRatchetLockSnapshots } from "./check-ratchet-lock.ts";
import {
  lockRegistryEntriesMonotonic,
  PACKAGE_PATH_REMAPS,
} from "./lib/ratchet-config-lock.ts";
import { resolveLintShardForPath } from "./run-lint.ts";

function buildPathClassSource(prefixes: readonly string[]): string {
  const lines = prefixes.map((prefix) => `  ${JSON.stringify(prefix)},`).join("\n");
  return [
    "const DOMAIN_PATH_PREFIXES = [",
    lines,
    "] as const;",
    'const DOMAIN_EXACT_FILES = new Set<string>(["packages/sdk/src/client.ts"]);',
    'const DISPLAY_PATH_PREFIXES = ["packages/ui/src/"] as const;',
    'const DISPLAY_APP_TSX_PREFIXES = ["apps/web/src/"] as const;',
    "const DISPLAY_FILENAME_RE = /presenter\\.ts$/i;",
    "",
  ].join("\n");
}

interface TestRegistryEntry {
  readonly file: string;
  readonly symbol: string;
  readonly literal?: string;
}

function buildOpenStringsSource(entries: readonly TestRegistryEntry[]): string {
  const lines = entries
    .map((entry) => {
      const litField = entry.literal === undefined ? "" : ` literal: ${JSON.stringify(entry.literal)},`;
      return `  { file: ${JSON.stringify(entry.file)}, symbol: ${JSON.stringify(entry.symbol)},${litField} category: "third_party_type", reason: "test" },`;
    })
    .join("\n");
  return ["export const OPEN_STRING_REGISTRY = [", lines, "] as const;", ""].join("\n");
}

const OLD_SYNC = "packages/sdk/src/react/sync/";
const NEW_SYNC = "packages/client-runtime/src/sync/";
const OLD_REPLICA = "packages/sdk/src/react/replica/";
const NEW_REPLICA = "packages/client-runtime/src/replica/";
const OLD_CONTROLLERS = "packages/sdk/src/controllers/";
const NEW_CONTROLLERS = "packages/client-runtime/src/controllers/";
const OLD_CACHE_SYNC = "packages/sdk/src/react/replica/replica-cache-sync.ts";
const NEW_CACHE_SYNC = "packages/client-runtime/src/replica/replica-cache-sync.ts";

describe("PACKAGE_PATH_REMAPS static 1:1 migration lock (Slice 3.0)", () => {
  test("defines exact bijective remaps for Slice 3.1a paths and routes new packages to packages-core shard", () => {
    expect(PACKAGE_PATH_REMAPS).toEqual({
      [OLD_SYNC]: NEW_SYNC,
      [OLD_REPLICA]: NEW_REPLICA,
      [OLD_CACHE_SYNC]: NEW_CACHE_SYNC,
    });
    const keys = Object.keys(PACKAGE_PATH_REMAPS);
    const values = Object.values(PACKAGE_PATH_REMAPS);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(values).size).toBe(values.length);
    expect(Object.hasOwn(PACKAGE_PATH_REMAPS, OLD_CONTROLLERS)).toBe(false);

    expect(resolveLintShardForPath("packages/client-runtime/src/index.ts")).toBe("packages-core");
    expect(resolveLintShardForPath("packages/migration-core/src/index.ts")).toBe("packages-core");
  });

  test("DOMAIN_PATH_PREFIXES allows 1:1 remaps (including pre-registered Slice 3.0 targets) and rejects unmapped or dropped entries", () => {
    const pre30Base = buildPathClassSource([
      "packages/core/src/",
      OLD_CONTROLLERS,
      OLD_SYNC,
      OLD_REPLICA,
    ]);
    // Slice 3.0 appends new prefixes while keeping old prefixes intact.
    const post30Cur = buildPathClassSource([
      "packages/core/src/",
      OLD_CONTROLLERS,
      OLD_SYNC,
      OLD_REPLICA,
      NEW_SYNC,
      NEW_REPLICA,
      NEW_CONTROLLERS,
    ]);
    expect(
      auditRatchetLockSnapshots(
        { codeSmellPathClassification: pre30Base },
        { codeSmellPathClassification: post30Cur },
      ).passed,
    ).toBe(true);

    // Direct 1:1 remap from pre-3.0 state passes.
    const directRemapped = buildPathClassSource([
      "packages/core/src/",
      OLD_CONTROLLERS,
      NEW_SYNC,
      NEW_REPLICA,
    ]);
    expect(
      auditRatchetLockSnapshots(
        { codeSmellPathClassification: pre30Base },
        { codeSmellPathClassification: directRemapped },
      ).passed,
    ).toBe(true);

    // Slice 3.1a transition from post-3.0 state (targets already present in base) passes.
    const post31aCur = buildPathClassSource([
      "packages/core/src/",
      OLD_CONTROLLERS,
      NEW_SYNC,
      NEW_REPLICA,
      NEW_CONTROLLERS,
    ]);
    expect(
      auditRatchetLockSnapshots(
        { codeSmellPathClassification: post30Cur },
        { codeSmellPathClassification: post31aCur },
      ).passed,
    ).toBe(true);

    // Deleting an unmapped prefix is rejected (including controllers/, which keeps draft-safety.ts in sdk).
    const droppedControllers = auditRatchetLockSnapshots(
      { codeSmellPathClassification: post30Cur },
      {
        codeSmellPathClassification: buildPathClassSource([
          "packages/core/src/",
          OLD_SYNC,
          OLD_REPLICA,
          NEW_SYNC,
          NEW_REPLICA,
          NEW_CONTROLLERS,
        ]),
      },
    );
    expect(droppedControllers.passed).toBe(false);
    expect(droppedControllers.violations.some((v) => v.includes(OLD_CONTROLLERS))).toBe(true);

    // Deleting a mapped prefix without keeping its remap target is rejected.
    const droppedBoth = auditRatchetLockSnapshots(
      { codeSmellPathClassification: post30Cur },
      {
        codeSmellPathClassification: buildPathClassSource([
          "packages/core/src/",
          OLD_CONTROLLERS,
          OLD_REPLICA,
          NEW_REPLICA,
          NEW_CONTROLLERS,
        ]),
      },
    );
    expect(droppedBoth.passed).toBe(false);
    expect(droppedBoth.violations.some((v) => v.includes(OLD_SYNC))).toBe(true);

    // Deleting the newly added target while keeping the old prefix is also rejected.
    const droppedNewTarget = auditRatchetLockSnapshots(
      { codeSmellPathClassification: post30Cur },
      {
        codeSmellPathClassification: buildPathClassSource([
          "packages/core/src/",
          OLD_CONTROLLERS,
          OLD_SYNC,
          OLD_REPLICA,
          NEW_REPLICA,
          NEW_CONTROLLERS,
        ]),
      },
    );
    expect(droppedNewTarget.passed).toBe(false);
    expect(droppedNewTarget.violations.some((v) => v.includes(NEW_SYNC))).toBe(true);
  });

  test("OPEN_STRING_REGISTRY allows exact 1:1 migration without increasing count", () => {
    const base = buildOpenStringsSource([
      { file: OLD_CACHE_SYNC, symbol: "query.state.status", literal: "error" },
      { file: "apps/server/src/mcp/handlers/entities.ts", symbol: "item.entityType" },
    ]);
    const migrated = buildOpenStringsSource([
      { file: NEW_CACHE_SYNC, symbol: "query.state.status", literal: "error" },
      { file: "apps/server/src/mcp/handlers/entities.ts", symbol: "item.entityType" },
    ]);
    expect(
      auditRatchetLockSnapshots(
        { domainLiteralOpenStrings: base },
        { domainLiteralOpenStrings: migrated },
      ).passed,
    ).toBe(true);

    // Migrating while also deleting another entry decreases count and passes.
    const migratedAndShrank = buildOpenStringsSource([
      { file: NEW_CACHE_SYNC, symbol: "query.state.status", literal: "error" },
    ]);
    expect(
      auditRatchetLockSnapshots(
        { domainLiteralOpenStrings: base },
        { domainLiteralOpenStrings: migratedAndShrank },
      ).passed,
    ).toBe(true);
  });

  test("OPEN_STRING_REGISTRY rejects coexistence, count increases, tampered symbol/literal, unregistered paths, and non-bijective remaps", () => {
    const base = buildOpenStringsSource([
      { file: OLD_CACHE_SYNC, symbol: "query.state.status", literal: "error" },
      { file: "apps/server/src/mcp/handlers/entities.ts", symbol: "item.entityType" },
    ]);

    // Old and new coexisting increases total count and must fail.
    const coexistGrow = auditRatchetLockSnapshots(
      { domainLiteralOpenStrings: base },
      {
        domainLiteralOpenStrings: buildOpenStringsSource([
          { file: OLD_CACHE_SYNC, symbol: "query.state.status", literal: "error" },
          { file: NEW_CACHE_SYNC, symbol: "query.state.status", literal: "error" },
          { file: "apps/server/src/mcp/handlers/entities.ts", symbol: "item.entityType" },
        ]),
      },
    );
    expect(coexistGrow.passed).toBe(false);
    expect(coexistGrow.violations.some((v) => v.includes(NEW_CACHE_SYNC))).toBe(true);

    // Keeping old and adding new while deleting an unrelated entry (flat count) must still fail.
    const coexistFlat = auditRatchetLockSnapshots(
      { domainLiteralOpenStrings: base },
      {
        domainLiteralOpenStrings: buildOpenStringsSource([
          { file: OLD_CACHE_SYNC, symbol: "query.state.status", literal: "error" },
          { file: NEW_CACHE_SYNC, symbol: "query.state.status", literal: "error" },
        ]),
      },
    );
    expect(coexistFlat.passed).toBe(false);

    // Duplicating the migrated target (even if total stays flat by deleting another entry) must fail.
    const duplicateTarget = auditRatchetLockSnapshots(
      { domainLiteralOpenStrings: base },
      {
        domainLiteralOpenStrings: buildOpenStringsSource([
          { file: NEW_CACHE_SYNC, symbol: "query.state.status", literal: "error" },
          { file: NEW_CACHE_SYNC, symbol: "query.state.status", literal: "error" },
        ]),
      },
    );
    expect(duplicateTarget.passed).toBe(false);

    // Migrating plus adding an unrelated extra entry (total increased) must fail both checks.
    const migratePlusExtra = auditRatchetLockSnapshots(
      { domainLiteralOpenStrings: base },
      {
        domainLiteralOpenStrings: buildOpenStringsSource([
          { file: NEW_CACHE_SYNC, symbol: "query.state.status", literal: "error" },
          { file: "apps/server/src/mcp/handlers/entities.ts", symbol: "item.entityType" },
          { file: "packages/client-runtime/src/other.ts", symbol: "foo.bar" },
        ]),
      },
    );
    expect(migratePlusExtra.passed).toBe(false);
    expect(
      migratePlusExtra.violations.some((v) => v.includes("total entry count increased")),
    ).toBe(true);

    // Tampered symbol during migration must fail.
    const tamperedSymbol = auditRatchetLockSnapshots(
      { domainLiteralOpenStrings: base },
      {
        domainLiteralOpenStrings: buildOpenStringsSource([
          { file: NEW_CACHE_SYNC, symbol: "query.state.phase", literal: "error" },
          { file: "apps/server/src/mcp/handlers/entities.ts", symbol: "item.entityType" },
        ]),
      },
    );
    expect(tamperedSymbol.passed).toBe(false);

    // Tampered literal during migration must fail.
    const tamperedLiteral = auditRatchetLockSnapshots(
      { domainLiteralOpenStrings: base },
      {
        domainLiteralOpenStrings: buildOpenStringsSource([
          { file: NEW_CACHE_SYNC, symbol: "query.state.status", literal: "pending" },
          { file: "apps/server/src/mcp/handlers/entities.ts", symbol: "item.entityType" },
        ]),
      },
    );
    expect(tamperedLiteral.passed).toBe(false);

    // Dropped literal during migration must fail.
    const droppedLiteral = auditRatchetLockSnapshots(
      { domainLiteralOpenStrings: base },
      {
        domainLiteralOpenStrings: buildOpenStringsSource([
          { file: NEW_CACHE_SYNC, symbol: "query.state.status" },
          { file: "apps/server/src/mcp/handlers/entities.ts", symbol: "item.entityType" },
        ]),
      },
    );
    expect(droppedLiteral.passed).toBe(false);

    // Unregistered new path swapping out an old entry (flat count) must fail.
    const unregisteredPath = auditRatchetLockSnapshots(
      { domainLiteralOpenStrings: base },
      {
        domainLiteralOpenStrings: buildOpenStringsSource([
          { file: "packages/client-runtime/src/unregistered.ts", symbol: "query.state.status", literal: "error" },
          { file: "apps/server/src/mcp/handlers/entities.ts", symbol: "item.entityType" },
        ]),
      },
    );
    expect(unregisteredPath.passed).toBe(false);

    // Adding the remap target when the old entry never existed in base must fail.
    const targetWithoutOld = auditRatchetLockSnapshots(
      {
        domainLiteralOpenStrings: buildOpenStringsSource([
          { file: "apps/server/src/mcp/handlers/entities.ts", symbol: "item.entityType" },
        ]),
      },
      {
        domainLiteralOpenStrings: buildOpenStringsSource([
          { file: NEW_CACHE_SYNC, symbol: "query.state.status", literal: "error" },
        ]),
      },
    );
    expect(targetWithoutOld.passed).toBe(false);

    // Non-bijective (many-to-one) remap table fails closed.
    const collidingViolations: string[] = [];
    lockRegistryEntriesMonotonic(
      "scripts/lib/domain-literal-open-strings.ts",
      "OPEN_STRING_REGISTRY",
      buildOpenStringsSource([
        { file: "a.ts", symbol: "s", literal: "x" },
        { file: "b.ts", symbol: "s", literal: "x" },
      ]),
      buildOpenStringsSource([{ file: "target.ts", symbol: "s", literal: "x" }]),
      "test",
      collidingViolations,
      { "a.ts": "target.ts", "b.ts": "target.ts" },
    );
    expect(collidingViolations.length).toBeGreaterThan(0);

    // Migrating onto an already-present target entry in base is rejected.
    const collapseOntoExistingViolations: string[] = [];
    lockRegistryEntriesMonotonic(
      "scripts/lib/domain-literal-open-strings.ts",
      "OPEN_STRING_REGISTRY",
      buildOpenStringsSource([
        { file: OLD_CACHE_SYNC, symbol: "query.state.status", literal: "error" },
        { file: NEW_CACHE_SYNC, symbol: "query.state.status", literal: "error" },
      ]),
      buildOpenStringsSource([
        { file: NEW_CACHE_SYNC, symbol: "query.state.status", literal: "error" },
        { file: NEW_CACHE_SYNC, symbol: "query.state.status", literal: "error" },
      ]),
      "test",
      collapseOntoExistingViolations,
      PACKAGE_PATH_REMAPS,
    );
    expect(collapseOntoExistingViolations.length).toBeGreaterThan(0);
  });
});

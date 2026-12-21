import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  isFiniteNumberPure,
  isNonEmptyStringPure,
  isNonNegSafeIntPure,
  isNullableFiniteNumberPure,
  isNullableNonNegSafeIntPure,
  isNullableStringPure,
  isOpenEntityTypePure,
  isPlainRecordPure,
  isStorageMigrationTerminalComplete,
  parseMobileCrashDraftEnvelope,
  parsePersistedGenerationFence,
  parseStorageMigrationRecord,
  serializeStorageMigrationRecord,
  shouldResumeStorageMigrationForward,
  STORAGE_MIGRATION_RECORD_SCHEMA_VERSION,
  toPersistedGenerationFence,
  type LocalCodecParseFailureReason,
  type LocalCodecParseResult,
  type LocalDraftProvenanceOrigin,
  type LocalFenceReason,
  type LocalOpenEntityType,
  type ParsedMobileCrashDraftEnvelope,
  type ParsedPersistedGenerationFence,
  type StorageMigrationPhase,
  type StorageMigrationRecord,
  type StorageMigrationSurface,
} from "./worker-safe.ts";

describe("local-codecs-pure zero-zod closure & primitives", () => {
  test("local-codecs-pure.ts bundles without runtime schema markers or external dependencies", async () => {
    const coreSrc = import.meta.dirname;
    const forbiddenMarkers = ["_zod", "$Zod", "zod/v4", "ZodError", "toJSONSchema"] as const;
    const built = await Bun.build({
      entrypoints: [join(coreSrc, "local-codecs-pure.ts")],
      target: "bun",
    });
    expect(built.success).toBe(true);
    const output = await built.outputs[0]?.text();
    expect(output).toBeDefined();
    for (const marker of forbiddenMarkers) {
      expect(output).not.toContain(marker);
    }
  });

  test("validates primitive guards and open entity types accurately", () => {
    expect(isPlainRecordPure({})).toBe(true);
    expect(isPlainRecordPure(null)).toBe(false);
    expect(isPlainRecordPure([])).toBe(false);
    expect(isPlainRecordPure("x")).toBe(false);

    expect(isNonEmptyStringPure("a")).toBe(true);
    expect(isNonEmptyStringPure("")).toBe(false);
    expect(isNonEmptyStringPure(1)).toBe(false);

    expect(isNonNegSafeIntPure(0)).toBe(true);
    expect(isNonNegSafeIntPure(3)).toBe(true);
    expect(isNonNegSafeIntPure(-1)).toBe(false);
    expect(isNonNegSafeIntPure(1.5)).toBe(false);
    expect(isNonNegSafeIntPure(Number.NaN)).toBe(false);

    expect(isFiniteNumberPure(0)).toBe(true);
    expect(isFiniteNumberPure(-2.5)).toBe(true);
    expect(isFiniteNumberPure(Number.POSITIVE_INFINITY)).toBe(false);

    expect(isNullableStringPure(null)).toBe(true);
    expect(isNullableStringPure("")).toBe(true);
    expect(isNullableStringPure(42)).toBe(false);

    expect(isNullableFiniteNumberPure(null)).toBe(true);
    expect(isNullableFiniteNumberPure(3.14)).toBe(true);
    expect(isNullableFiniteNumberPure(Number.NaN)).toBe(false);

    expect(isNullableNonNegSafeIntPure(null)).toBe(true);
    expect(isNullableNonNegSafeIntPure(0)).toBe(true);
    expect(isNullableNonNegSafeIntPure(-1)).toBe(false);

    const openValid: readonly LocalOpenEntityType[] = [
      "document",
      "task",
      "entity_property_index",
      "custom:book_note",
    ];
    for (const value of openValid) {
      expect(isOpenEntityTypePure(value)).toBe(true);
    }
    expect(isOpenEntityTypePure("bogus_entity")).toBe(false);
    expect(isOpenEntityTypePure("custom:BadCase")).toBe(false);
    expect(isOpenEntityTypePure(123)).toBe(false);
  });
});

describe("frozen v3 fixtures: generation fence & mobile crash draft envelopes", () => {
  test("parsePersistedGenerationFence preserves valid v3 records and fails closed on unknown reason or bad JSON", () => {
    expect(parsePersistedGenerationFence(null)).toBeNull();
    expect(parsePersistedGenerationFence("")).toBeNull();

    const reason: LocalFenceReason = "token_revoked";
    const validRaw = JSON.stringify({
      generation: 2,
      endpoint: "https://example.test",
      accountId: "acc_1",
      sessionId: "ses_1",
      ownerKey: "owner_1",
      reason,
      retryPending: true,
      quarantinedNamespaces: ["ns_a", "", 9, "ns_b"],
      fencedAt: "2026-12-01T00:00:00.000Z",
      localError: "offline",
    });
    const validRes: LocalCodecParseResult<ParsedPersistedGenerationFence> | null =
      parsePersistedGenerationFence(validRaw);
    expect(validRes?.ok).toBe(true);
    if (validRes?.ok) {
      expect(validRes.value.reason).toBe("token_revoked");
      expect(validRes.value.quarantinedNamespaces).toEqual(["ns_a", "ns_b"]);
      expect(validRes.value.retryPending).toBe(true);
      expect(validRes.value.fencedAt).toBe("2026-12-01T00:00:00.000Z");
      expect(validRes.value.localError).toBe("offline");
    }

    const unknownReasonRes = parsePersistedGenerationFence(
      JSON.stringify({
        generation: 2,
        endpoint: "https://example.test",
        accountId: "acc_1",
        sessionId: "ses_1",
        ownerKey: "owner_1",
        reason: "future_reason",
      }),
    );
    expect(unknownReasonRes?.ok).toBe(false);
    if (unknownReasonRes && !unknownReasonRes.ok) {
      expect(unknownReasonRes.reason).toBe("unknown_reason");
    }

    const corruptJsonRes = parsePersistedGenerationFence("{bad");
    expect(corruptJsonRes?.ok).toBe(false);
    if (corruptJsonRes && !corruptJsonRes.ok) {
      expect(corruptJsonRes.reason).toBe("invalid_json");
    }

    const arrayRes = parsePersistedGenerationFence("[]");
    expect(arrayRes?.ok).toBe(false);
    if (arrayRes && !arrayRes.ok) {
      expect(arrayRes.reason).toBe("invalid_shape");
    }

    const missingIdentityRes = parsePersistedGenerationFence(
      JSON.stringify({ generation: Number.NaN, reason }),
    );
    expect(missingIdentityRes?.ok).toBe(false);
    if (missingIdentityRes && !missingIdentityRes.ok) {
      expect(missingIdentityRes.reason).toBe("invalid_field");
    }
  });

  test("toPersistedGenerationFence clones quarantinedNamespaces, applies nowIso fallback, and preserves optional localError", () => {
    const namespaces = ["ns_1", "ns_2"];
    const base: ParsedPersistedGenerationFence = {
      generation: 3,
      endpoint: "https://example.test",
      accountId: "acc_1",
      sessionId: "ses_1",
      ownerKey: "owner_1",
      reason: "token_revoked",
      retryPending: true,
      quarantinedNamespaces: namespaces,
    };
    const defaulted = toPersistedGenerationFence(base, "2026-12-22T00:00:00.000Z");
    expect(defaulted.fencedAt).toBe("2026-12-22T00:00:00.000Z");
    expect(defaulted.quarantinedNamespaces).toEqual(["ns_1", "ns_2"]);
    expect(defaulted.quarantinedNamespaces).not.toBe(namespaces);
    expect("localError" in defaulted).toBe(false);

    const explicit = toPersistedGenerationFence(
      { ...base, fencedAt: "2026-12-20T00:00:00.000Z", localError: "boom" },
      "2026-12-22T00:00:00.000Z",
    );
    expect(explicit.fencedAt).toBe("2026-12-20T00:00:00.000Z");
    expect(explicit.localError).toBe("boom");

    const autoIso = toPersistedGenerationFence(base);
    expect(autoIso.fencedAt.length).toBeGreaterThan(0);
    expect(Number.isNaN(Date.parse(autoIso.fencedAt))).toBe(false);
  });

  test("parseMobileCrashDraftEnvelope reads minimal legacy 4-field & extended envelopes without mutating storage", () => {
    expect(parseMobileCrashDraftEnvelope(null)).toBeNull();
    expect(parseMobileCrashDraftEnvelope("")).toBeNull();

    const minimalRes = parseMobileCrashDraftEnvelope(
      JSON.stringify({
        docId: "doc_leg_1",
        baseVersion: 2.9,
        markdown: "# Legacy",
        updatedAt: 1700000000000.4,
      }),
      "doc_leg_1",
    );
    expect(minimalRes?.ok).toBe(true);
    if (minimalRes?.ok) {
      expect(minimalRes.value).toEqual({
        docId: "doc_leg_1",
        baseVersion: 2,
        markdown: "# Legacy",
        updatedAt: 1700000000000,
      });
    }

    const origin: LocalDraftProvenanceOrigin = "server_replica_edit";
    const extendedRes: LocalCodecParseResult<ParsedMobileCrashDraftEnvelope> | null =
      parseMobileCrashDraftEnvelope(
        JSON.stringify({
          docId: "doc_ext_1",
          baseVersion: 3,
          markdown: "# Extended",
          updatedAt: 1700000001000,
          title: "Title",
          origin,
          derivedFromServerReplica: true,
          serverEntityId: null,
          spaceId: "spc_1",
          ownerKey: "owner_1",
          revision: 4,
          namespace: "ns_1",
          savedAt: "2026-12-01T00:00:00.000Z",
        }),
      );
    expect(extendedRes?.ok).toBe(true);
    if (extendedRes?.ok) {
      expect(extendedRes.value.origin).toBe("server_replica_edit");
      expect(extendedRes.value.derivedFromServerReplica).toBe(true);
      expect(extendedRes.value.serverEntityId).toBeNull();
      expect(extendedRes.value.revision).toBe(4);
    }

    const badDocIdRes = parseMobileCrashDraftEnvelope(
      JSON.stringify({ docId: "doc_other", baseVersion: 1, markdown: "", updatedAt: 1 }),
      "doc_expected",
    );
    expect(badDocIdRes?.ok).toBe(false);
    if (badDocIdRes && !badDocIdRes.ok) {
      expect(badDocIdRes.reason).toBe("doc_id_mismatch");
    }

    const missingDocIdRes = parseMobileCrashDraftEnvelope(
      JSON.stringify({ baseVersion: 1, markdown: "", updatedAt: 1 }),
    );
    expect(missingDocIdRes?.ok).toBe(false);
    if (missingDocIdRes && !missingDocIdRes.ok) {
      expect(missingDocIdRes.reason).toBe("missing_field");
    }

    const invalidFieldsRes = parseMobileCrashDraftEnvelope(
      JSON.stringify({ docId: "doc_bad", baseVersion: -1, markdown: "", updatedAt: 0 }),
    );
    expect(invalidFieldsRes?.ok).toBe(false);
    if (invalidFieldsRes && !invalidFieldsRes.ok) {
      expect(invalidFieldsRes.reason).toBe("invalid_field");
    }

    const badJsonRes = parseMobileCrashDraftEnvelope("{oops");
    expect(badJsonRes?.ok).toBe(false);
    if (badJsonRes && !badJsonRes.ok) {
      expect(badJsonRes.reason).toBe("invalid_json");
    }
  });
});

describe("B9d shared zero-Zod StorageMigrationRecord contract", () => {
  const validRecord = (
    overrides: Partial<StorageMigrationRecord> = {},
  ): StorageMigrationRecord => ({
    schemaVersion: STORAGE_MIGRATION_RECORD_SCHEMA_VERSION,
    surface: "web",
    fromStorageVersion: 3,
    toStorageVersion: 4,
    fromNamespace: "ns_v3_abc",
    toNamespace: "ns_v4_def",
    phase: "preparing",
    startedAt: "2026-12-21T00:00:00.000Z",
    updatedAt: "2026-12-21T00:01:00.000Z",
    committedAt: null,
    completedAt: null,
    checksums: { outbox: "a".repeat(64), blobs: "b".repeat(64) },
    counts: { outbox: 2, deadLetters: 0, pendingBlobs: 1, aliases: 3, drafts: 4 },
    clientIdHash: "c".repeat(64),
    lastError: null,
    ...overrides,
  });

  test("worker-safe.ts and protocol-lite.ts remain zero-Zod after adding migration contract", async () => {
    const coreSrc = import.meta.dirname;
    const forbiddenMarkers = ["_zod", "$Zod", "zod/v4", "ZodError", "toJSONSchema"] as const;
    for (const entry of ["worker-safe.ts", "protocol-lite.ts"] as const) {
      // Keep zero-dep nanoid external to avoid Bun 1.3.14 concurrent shard EISDIR on nanoid/index.js.
      const built = await Bun.build({
        entrypoints: [join(coreSrc, entry)],
        target: "bun",
        external: ["nanoid"],
      });
      expect(built.success).toBe(true);
      const output = await built.outputs[0]?.text();
      expect(output).toBeDefined();
      for (const marker of forbiddenMarkers) {
        expect(output).not.toContain(marker);
      }
      expect(output).not.toMatch(/["']zod(?:\/[^"']*)?["']/);
    }
  });

  test("round-trips all 7 phases and 5 surfaces and enforces forward-resume / terminal-complete predicates", () => {
    expect(parseStorageMigrationRecord(null)).toBeNull();
    expect(parseStorageMigrationRecord("")).toBeNull();

    const surfaces: readonly StorageMigrationSurface[] = [
      "web",
      "mobile",
      "sync_engine",
      "desktop",
      "clipper",
    ];
    for (const surface of surfaces) {
      const serialized = serializeStorageMigrationRecord(validRecord({ surface }));
      const parsed = parseStorageMigrationRecord(serialized);
      expect(parsed?.ok).toBe(true);
      if (parsed?.ok) expect(parsed.value.surface).toBe(surface);
    }

    const phases: readonly StorageMigrationPhase[] = [
      "preparing",
      "copying",
      "reconciling",
      "committed",
      "verified",
      "completed",
      "aborted",
    ];
    for (const phase of phases) {
      const record = validRecord({
        phase,
        committedAt:
          phase === "committed" || phase === "verified" || phase === "completed"
            ? "2026-12-21T00:02:00.000Z"
            : null,
        completedAt: phase === "completed" ? "2026-12-21T00:03:00.000Z" : null,
        lastError: phase === "aborted" ? "ENOSPC" : null,
        clientIdHash: phase === "aborted" ? null : "c".repeat(64),
      });
      const parsed = parseStorageMigrationRecord(serializeStorageMigrationRecord(record));
      expect(parsed?.ok).toBe(true);
      if (parsed?.ok) {
        expect(parsed.value).toEqual(record);
        expect(shouldResumeStorageMigrationForward(parsed.value)).toBe(
          phase === "committed" || phase === "verified",
        );
        expect(isStorageMigrationTerminalComplete(parsed.value)).toBe(phase === "completed");
      }
    }
  });

  test("rejects corrupt JSON, wrong shape, bad version progression, invalid counts, non-string checksums, and bad enums", () => {
    const cases: readonly {
      readonly name: string;
      readonly raw: string;
      readonly reason: LocalCodecParseFailureReason;
    }[] = [
      { name: "corrupt json", raw: "{broken", reason: "invalid_json" },
      { name: "array shape", raw: "[]", reason: "invalid_shape" },
      {
        name: "bad schemaVersion",
        raw: JSON.stringify({ ...validRecord(), schemaVersion: 2 }),
        reason: "invalid_field",
      },
      {
        name: "unknown surface",
        raw: JSON.stringify({ ...validRecord(), surface: "fridge" }),
        reason: "invalid_field",
      },
      {
        name: "unknown phase",
        raw: JSON.stringify({ ...validRecord(), phase: "rollback" }),
        reason: "invalid_field",
      },
      {
        name: "equal storage versions",
        raw: JSON.stringify({ ...validRecord(), fromStorageVersion: 4, toStorageVersion: 4 }),
        reason: "invalid_field",
      },
      {
        name: "descending storage versions",
        raw: JSON.stringify({ ...validRecord(), fromStorageVersion: 5, toStorageVersion: 4 }),
        reason: "invalid_field",
      },
      {
        name: "negative storage version",
        raw: JSON.stringify({ ...validRecord(), fromStorageVersion: -1, toStorageVersion: 4 }),
        reason: "invalid_field",
      },
      {
        name: "missing namespace",
        raw: JSON.stringify({ ...validRecord(), fromNamespace: undefined }),
        reason: "missing_field",
      },
      {
        name: "empty updatedAt",
        raw: JSON.stringify({ ...validRecord(), updatedAt: "" }),
        reason: "invalid_field",
      },
      {
        name: "non-nullable committedAt number",
        raw: JSON.stringify({ ...validRecord(), committedAt: 123 }),
        reason: "invalid_field",
      },
      {
        name: "non-string clientIdHash",
        raw: JSON.stringify({ ...validRecord(), clientIdHash: true }),
        reason: "invalid_field",
      },
      {
        name: "non-string lastError",
        raw: JSON.stringify({ ...validRecord(), lastError: {} }),
        reason: "invalid_field",
      },
      {
        name: "checksums array",
        raw: JSON.stringify({ ...validRecord(), checksums: [] }),
        reason: "invalid_field",
      },
      {
        name: "non-string checksum value",
        raw: JSON.stringify({ ...validRecord(), checksums: { outbox: 42 } }),
        reason: "invalid_field",
      },
      {
        name: "missing counts field",
        raw: JSON.stringify({
          ...validRecord(),
          counts: { outbox: 1, deadLetters: 0, pendingBlobs: 0, aliases: 0 },
        }),
        reason: "missing_field",
      },
      {
        name: "negative count",
        raw: JSON.stringify({
          ...validRecord(),
          counts: { outbox: -1, deadLetters: 0, pendingBlobs: 0, aliases: 0, drafts: 0 },
        }),
        reason: "invalid_field",
      },
      {
        name: "fractional count",
        raw: JSON.stringify({
          ...validRecord(),
          counts: { outbox: 1.5, deadLetters: 0, pendingBlobs: 0, aliases: 0, drafts: 0 },
        }),
        reason: "invalid_field",
      },
      {
        name: "whitespace-only fromNamespace",
        raw: JSON.stringify({ ...validRecord(), fromNamespace: "   " }),
        reason: "invalid_field",
      },
      {
        name: "whitespace-only toNamespace",
        raw: JSON.stringify({ ...validRecord(), toNamespace: "\t\n" }),
        reason: "invalid_field",
      },
      {
        name: "whitespace-only startedAt",
        raw: JSON.stringify({ ...validRecord(), startedAt: "  " }),
        reason: "invalid_field",
      },
      {
        name: "whitespace-only updatedAt",
        raw: JSON.stringify({ ...validRecord(), updatedAt: "  " }),
        reason: "invalid_field",
      },
      {
        name: "empty clientIdHash",
        raw: JSON.stringify({ ...validRecord(), clientIdHash: "" }),
        reason: "invalid_field",
      },
      {
        name: "whitespace-only clientIdHash",
        raw: JSON.stringify({ ...validRecord(), clientIdHash: "   " }),
        reason: "invalid_field",
      },
      {
        name: "empty lastError",
        raw: JSON.stringify({ ...validRecord(), lastError: "" }),
        reason: "invalid_field",
      },
      {
        name: "whitespace-only lastError",
        raw: JSON.stringify({ ...validRecord(), lastError: "   " }),
        reason: "invalid_field",
      },
      {
        name: "empty committedAt on committed phase",
        raw: JSON.stringify({
          ...validRecord(),
          phase: "committed",
          committedAt: "",
          completedAt: null,
        }),
        reason: "invalid_field",
      },
      {
        name: "whitespace-only committedAt on committed phase",
        raw: JSON.stringify({
          ...validRecord(),
          phase: "committed",
          committedAt: "   ",
          completedAt: null,
        }),
        reason: "invalid_field",
      },
      {
        name: "empty completedAt on completed phase",
        raw: JSON.stringify({
          ...validRecord(),
          phase: "completed",
          committedAt: "2026-12-21T00:02:00.000Z",
          completedAt: "",
        }),
        reason: "invalid_field",
      },
      {
        name: "whitespace-only completedAt on completed phase",
        raw: JSON.stringify({
          ...validRecord(),
          phase: "completed",
          committedAt: "2026-12-21T00:02:00.000Z",
          completedAt: "   ",
        }),
        reason: "invalid_field",
      },
      {
        name: "empty checksum key",
        raw: JSON.stringify({ ...validRecord(), checksums: { "": "a".repeat(64) } }),
        reason: "invalid_field",
      },
      {
        name: "whitespace-only checksum key",
        raw: JSON.stringify({ ...validRecord(), checksums: { "   ": "a".repeat(64) } }),
        reason: "invalid_field",
      },
      {
        name: "empty checksum value",
        raw: JSON.stringify({ ...validRecord(), checksums: { outbox: "" } }),
        reason: "invalid_field",
      },
      {
        name: "whitespace-only checksum value",
        raw: JSON.stringify({ ...validRecord(), checksums: { outbox: "   " } }),
        reason: "invalid_field",
      },
    ];
    for (const testCase of cases) {
      const res = parseStorageMigrationRecord(testCase.raw);
      expect(res?.ok, testCase.name).toBe(false);
      if (res && !res.ok) {
        expect(res.reason, testCase.name).toBe(testCase.reason);
      }
    }
  });

  test("rejects inconsistent phase and committedAt/completedAt timestamp combinations", () => {
    const tsCommit = "2026-12-21T00:02:00.000Z";
    const tsComplete = "2026-12-21T00:03:00.000Z";
    const invalidCombos: readonly {
      readonly phase: StorageMigrationPhase;
      readonly committedAt: string | null;
      readonly completedAt: string | null;
    }[] = [
      // Pre-commit / aborted phases must have both timestamps null.
      ...(["preparing", "copying", "reconciling", "aborted"] as const).flatMap((phase) => [
        { phase, committedAt: tsCommit, completedAt: null },
        { phase, committedAt: null, completedAt: tsComplete },
        { phase, committedAt: tsCommit, completedAt: tsComplete },
      ]),
      // Post-commit non-terminal phases require committedAt !== null and completedAt === null.
      ...(["committed", "verified"] as const).flatMap((phase) => [
        { phase, committedAt: null, completedAt: null },
        { phase, committedAt: null, completedAt: tsComplete },
        { phase, committedAt: tsCommit, completedAt: tsComplete },
      ]),
      // Terminal completed phase requires both timestamps non-null.
      { phase: "completed", committedAt: null, completedAt: null },
      { phase: "completed", committedAt: tsCommit, completedAt: null },
      { phase: "completed", committedAt: null, completedAt: tsComplete },
    ];

    for (const combo of invalidCombos) {
      const raw = JSON.stringify(validRecord(combo));
      const label = `${combo.phase} committedAt=${String(combo.committedAt)} completedAt=${String(combo.completedAt)}`;
      const res = parseStorageMigrationRecord(raw);
      expect(res?.ok, label).toBe(false);
      if (res && !res.ok) {
        expect(res.reason, label).toBe("invalid_field");
      }
    }
  });
});

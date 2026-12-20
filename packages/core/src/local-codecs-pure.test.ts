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
  parseMobileCrashDraftEnvelope,
  parsePersistedGenerationFence,
  type LocalCodecParseResult,
  type LocalDraftProvenanceOrigin,
  type LocalFenceReason,
  type LocalOpenEntityType,
  type ParsedMobileCrashDraftEnvelope,
  type ParsedPersistedGenerationFence,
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

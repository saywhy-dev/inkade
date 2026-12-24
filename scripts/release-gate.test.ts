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
    cwd: root, encoding: "utf8", timeout: 190_000,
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
    const content = cases.find((item) => item.id === "#11");
    expect(content?.evidence).toMatchObject({
      control: true,
      checks: {
        inlineAtLimit: true, stagedAtLimit: true, multibyteReadBack: true,
        inlineRejected: true, inlineAbsent: true, stagedRejected: true, stagedAbsent: true,
      },
    });
    expect(content?.status).toBe(report.stable ? "PASS" : "BLOCKED");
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
    const r2 = cases.find((item) => item.id === "R2");
    expect(record(r2?.evidence)).toMatchObject({
      control: true,
      checks: {
        outline500And501: true,
        singleOpOverflowClean: true,
        atomicGroupPreserved: true,
        midChunkFailureRecovers: true,
        inboxNotStarved: true,
      },
    });
    expect(r2?.status).toBe(report.stable ? "PASS" : "BLOCKED");
    const r3 = cases.find((item) => item.id === "R3");
    expect(record(r3?.evidence)).toMatchObject({
      control: true,
      checks: {
        allTwelveEntityClassesCovered: true,
        rejectRollbackAndReplayM2: true,
        conflictProjectionMatchesAuthoritative: true,
        discardClearsGhostProjections: true,
        restartPreservesExactProjection: true,
        lateAckNeverClobbersNewerEdit: true,
        sdkHydrationParity: true,
      },
    });
    expect(r3?.status).toBe(report.stable ? "PASS" : "BLOCKED");
    expect(report).not.toHaveProperty("mobileEvidenceSha256");
    for (const id of ["#1", "#2", "#14", "#19"]) {
      expect(cases.find((row) => row.id === id)).toMatchObject({
        status: "BLOCKED",
        reason: "missing-mobile-device-evidence",
      });
    }
    for (const [id, key] of [
      ["#6", "scale2004RoundTrip"],
      ["#12", "otherCannotConsume"],
      ["#10", "attachmentRejected"],
      ["#3", "restoredSurvives"],
      ["#4", "overwriteAccepted"],
      ["R4", "emptyOver50Pages"],
      ["R6", "restAndMcpFinalLimits"],
    ] as const) {
      const row = cases.find((item) => item.id === id);
      const evidence = record(row?.evidence);
      expect(evidence.control).toBe(true);
      const checkResult = record(evidence.checks)[key];
      expect(typeof checkResult).toBe("boolean");
      if (id === "#6") {
        expect(record(evidence.checks)).toMatchObject({
          smallRoundTrip: true,
          scale2004RoundTrip: true,
          diagnosticsRejectPartial: true,
        });
      }
      if (id === "#10") {
        expect(record(evidence.checks)).toMatchObject({
          attachmentRejected: true,
          attachmentUnchanged: true,
          pdfRejected: true,
          importRejected: true,
        });
      }
      if (id === "R6") {
        expect(record(evidence.checks)).toMatchObject({
          restAndMcpFinalLimits: true,
          dailyAndTaskNoteLimits: true,
          importFinalLimitsAndZipBomb: true,
        });
      }
      if (id === "#3") {
        expect(row?.surface).toBe("http + web-dom (not real browser)");
        expect(record(evidence.checks).confirmedPurge).toBe(true);
        expect(record(evidence.checks).selectionCleared).toBe(true);
      }
      if (id === "#4") {
        expect(row?.surface).toBe("http + web-dom (not real browser)");
        expect(record(evidence.checks)).toMatchObject({
          conflictDetected: true,
          overwriteAccepted: true,
          readBackMatches: true,
          staleAfterOverwriteRejected: true,
          webOverwriteClearsAndPreservesDraft: true,
        });
      }
      if (id === "R4") {
        expect(row?.surface).toBe("http + web-dom (not real browser)");
        expect(record(evidence.checks)).toMatchObject({
          singlePurgeAndAuth: true,
          bulkPartialAndGeneration: true,
          emptyOver50Pages: true,
          undoRestoreRoundTrip: true,
          txRollbackNoLeak: true,
          webOver50AndPartialFailure: true,
        });
      }
      if (!checkResult && report.stable) expect(row?.status).toBe("FAIL");
      if (!report.stable) expect(row?.status).toBe("BLOCKED");
    }
    const s13 = cases.find((item) => item.id === "#13");
    expect(record(s13?.evidence)).toMatchObject({
      control: true,
      checks: {
        restLargeDocWriteAndReadBack: true,
        syncLargeDocWriteAndReadBack: true,
        healthResponsiveDuringWrite: true,
        writeLatencyAndSearchable: true,
        rssBoundedAndRecovers: true,
      },
    });
    expect(s13?.status).toBe(report.stable ? "PASS" : "BLOCKED");
    const s16 = cases.find((item) => item.id === "#16");
    expect(record(s16?.evidence)).toMatchObject({
      control: true,
      checks: {
        healthResponsiveDuringSearch: true,
        frequentTermBounded: true,
        tailMatchRelevant: true,
        noSpaceWordBounded: true,
        concurrentNormalSearch: true,
      },
    });
    expect(s16?.status).toBe(report.stable ? "PASS" : "BLOCKED");
    const r7 = cases.find((item) => item.id === "R7");
    expect(record(r7?.evidence)).toMatchObject({
      control: true,
      checks: {
        rowidDeleteNoUnindexedScan: true,
        localFtsQueryBounded: true,
        outlineFiveStateParity: true,
        lastNodeDeletedNoResurrect: true,
        crossPageRehydrated: true,
      },
    });
    expect(r7?.status).toBe(report.stable ? "PASS" : "BLOCKED");
    const wp1 = cases.find((item) => item.id === "#5");
    expect(wp1?.surface).toBe("http + web-dom (not real browser)");
    expect(record(wp1?.evidence)).toMatchObject({
      control: true,
      checks: {
        bulk120AllSynced: true,
        followUpEditSynced: true,
        singleFailureIsolated: true,
        webBulk120AndSingleFailureBadge: true,
      },
    });
    expect(wp1?.status).toBe(report.stable ? "PASS" : "BLOCKED");
    const r1 = cases.find((item) => item.id === "R1");
    expect(r1?.surface).toBe("http + web-dom (not real browser)");
    expect(record(r1?.evidence)).toMatchObject({
      control: true,
      checks: {
        oversizedNoInfiniteRetry: true,
        previewExactClosureAndStaleGuard: true,
        exportRedactedPayload: true,
        blockedListAndRecovery: true,
        webRecoveryUi: true,
      },
    });
    expect(r1?.status).toBe(report.stable ? "PASS" : "BLOCKED");
  }, 200_000);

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

  test("web selection JUnit parser and merger reject fake greens and never mask HTTP negatives", async () => {
    const {
      assessEvidence,
      mergeWebSelectionEvidence,
      parseWebSelectionJunit,
      WEB_SELECTION_TEST_FILE,
      WEB_SELECTION_TEST_NAME,
    } = await import("./check-release-gate.ts");
    const validXml = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="12" failures="0" skipped="0" time="1.2">
  <testsuite name="${WEB_SELECTION_TEST_FILE}" file="${WEB_SELECTION_TEST_FILE}" tests="1" assertions="12" failures="0" skipped="0" time="1.2">
    <testcase name="${WEB_SELECTION_TEST_NAME}" file="${WEB_SELECTION_TEST_FILE}" assertions="12" time="1.1" />
  </testsuite>
</testsuites>`;
    expect(parseWebSelectionJunit(validXml)).toMatchObject({ status: "PASS", tests: 1, assertions: 12 });
    const filteredXml = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="2" assertions="8" failures="0" skipped="1" time="1.2">
  <testsuite name="${WEB_SELECTION_TEST_FILE}" file="${WEB_SELECTION_TEST_FILE}" tests="2" assertions="8" failures="0" skipped="1" time="1.2">
    <testcase name="sibling filtered" file="${WEB_SELECTION_TEST_FILE}" assertions="0" time="0"><skipped /></testcase>
    <testcase name="${WEB_SELECTION_TEST_NAME}" file="${WEB_SELECTION_TEST_FILE}" assertions="8" time="1.1" />
  </testsuite>
</testsuites>`;
    expect(parseWebSelectionJunit(filteredXml)).toMatchObject({ status: "PASS", tests: 2, assertions: 8, skipped: 1 });
    expect(parseWebSelectionJunit(filteredXml.replace("<skipped />", "")).status).toBe("BLOCKED");
    expect(parseWebSelectionJunit(filteredXml.replace("skipped=\"1\"", "skipped=\"2\"").replace("assertions=\"8\" time=\"1.1\" />", "assertions=\"0\" time=\"0\"><skipped /></testcase>")).status).toBe("BLOCKED");
    expect(parseWebSelectionJunit("").status).toBe("BLOCKED");
    expect(parseWebSelectionJunit("not xml").status).toBe("BLOCKED");
    expect(parseWebSelectionJunit(validXml.replaceAll('tests="1"', 'tests="0"')).status).toBe("BLOCKED");
    expect(
      parseWebSelectionJunit(
        validXml.replace(
          "/>",
          `/><testcase name="${WEB_SELECTION_TEST_NAME}" file="${WEB_SELECTION_TEST_FILE}" assertions="1" time="0.1" />`,
        ).replace('tests="1"', 'tests="2"'),
      ).status,
    ).toBe("BLOCKED");
    expect(parseWebSelectionJunit(validXml.replace(WEB_SELECTION_TEST_NAME, "wrong test")).status).toBe("BLOCKED");
    expect(parseWebSelectionJunit(validXml.replace(`file="${WEB_SELECTION_TEST_FILE}"`, 'file="other.test.tsx"').replace(`file="${WEB_SELECTION_TEST_FILE}"`, 'file="other.test.tsx"')).status).toBe("BLOCKED");
    expect(parseWebSelectionJunit(validXml.replaceAll('assertions="12"', 'assertions="0"')).status).toBe("BLOCKED");
    expect(parseWebSelectionJunit(validXml.replace('skipped="0"', 'skipped="1"')).status).toBe("BLOCKED");
    expect(parseWebSelectionJunit(validXml.replace("/>", "><skipped/></testcase>")).status).toBe("BLOCKED");
    expect(parseWebSelectionJunit(validXml.replace("/>", "><error message=\"crash\"/></testcase>")).status).toBe("BLOCKED");
    expect(parseWebSelectionJunit(validXml.replace('failures="0"', 'failures="1"').replace("/>", "><failure>boom</failure></testcase>")).status).toBe("FAIL");

    const required = ["restoredSurvives", "newTrashGenerationSurvives", "selectionCleared", "attachmentsIntact", "confirmedPurge"];
    const serverPass = {
      control: true,
      checks: {
        restoredSurvives: true,
        newTrashGenerationSurvives: true,
        attachmentsIntact: true,
        confirmedPurge: true,
      },
    };
    const serverFail = {
      control: true,
      checks: {
        restoredSurvives: false,
        newTrashGenerationSurvives: true,
        attachmentsIntact: true,
        confirmedPurge: true,
      },
    };
    expect(parseWebSelectionJunit(validXml.slice(0, validXml.indexOf("</testsuite>"))).status).toBe("BLOCKED");
    expect(parseWebSelectionJunit(validXml.replaceAll(` file="${WEB_SELECTION_TEST_FILE}"`, "")).status).toBe("BLOCKED");
    const blockedWeb = { status: "BLOCKED" as const, reason: "timeout", rawXml: null, exitCode: null };
    const failedWeb = { status: "FAIL" as const, reason: "web-selection-assertion-failed", rawXml: "<xml/>", exitCode: 1 };
    const passedWeb = { status: "PASS" as const, rawXml: validXml, exitCode: 0 };

    expect(assessEvidence(mergeWebSelectionEvidence(serverPass, passedWeb), required, true)).toBe("PASS");
    const negative = { ...serverPass, checks: { ...serverPass.checks, selectionCleared: false } };
    expect(assessEvidence(mergeWebSelectionEvidence(negative, passedWeb), required, true)).toBe("FAIL");
    const forgedWeb = { ...serverPass, checks: { ...serverPass.checks, selectionCleared: true } };
    expect(assessEvidence(mergeWebSelectionEvidence(forgedWeb, blockedWeb), required, true)).toBe("BLOCKED");
    expect(assessEvidence(mergeWebSelectionEvidence(serverPass, blockedWeb), required, true)).toBe("BLOCKED");
    expect(assessEvidence(mergeWebSelectionEvidence(serverPass, failedWeb), required, true)).toBe("FAIL");
    expect(assessEvidence(mergeWebSelectionEvidence(serverFail, blockedWeb), required, true)).toBe("FAIL");
    expect(assessEvidence(mergeWebSelectionEvidence(serverFail, passedWeb), required, true)).toBe("FAIL");
    expect(assessEvidence(mergeWebSelectionEvidence(undefined, passedWeb), required, true)).toBe("BLOCKED");
  });

  test("mobile device scenarios record mobileEvidenceSha256 and enforce candidate binding when provided", async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { createHash } = await import("node:crypto");

    const listResult = cli("--list", "--json");
    expect(listResult.status).toBe(0);
    const listReport = record(JSON.parse(listResult.stdout));
    const dir = mkdtempSync(join(tmpdir(), "inkade-mobile-ev-"));
    try {
      const evidencePath = join(dir, "mobile-evidence.json");
      const head = String(listReport.head);
      const sourceTree = String(listReport.sourceTree);
      const payload = JSON.stringify({
        schemaVersion: 1,
        head,
        sourceTree,
        apkSha256: "f".repeat(64),
        device: "emulator-5588",
        avdName: "InkadeA1",
        control: true,
        scenarios: {
          "mobile-android-3": {
            control: true,
            checks: { remoteEditVisibleForeground: false },
          },
        },
      });
      writeFileSync(evidencePath, payload);
      const expectedSha = createHash("sha256").update(payload).digest("hex");

      const withEvidence = cli("--stage", "A", "--mobile-evidence", evidencePath, "--json");
      expect(withEvidence.status).toBe(1);
      const withReport = record(JSON.parse(withEvidence.stdout));
      expect(withReport.mobileEvidenceSha256).toBe(expectedSha);
      const cases = (withReport.cases as unknown[]).map(record);
      const row2 = cases.find((row) => row.id === "#2");
      expect(row2?.status).toBe(withReport.stable ? "FAIL" : "BLOCKED");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 200_000);

  test("B1 registers #17 server-mcp-cli-3 probe and keeps R8 honestly BLOCKED until B2/B4/B5/B8 land", async () => {
    const { assessEvidence, SERVER_PROBES } = await import("./check-release-gate.ts");
    const probe17 = SERVER_PROBES.get("server-mcp-cli-3");
    expect(probe17?.required).toEqual([
      "docRestDenyAndHidden",
      "taskRestDenyAndHidden",
      "objectRestAndMcpDenyAndHidden",
      "mcpNoDocTaskHardDeleteBypass",
      "syncHardDeleteConsistent",
      "auditRollbackDenyAndHidden",
    ]);

    const probeR8 = SERVER_PROBES.get("R8");
    expect(probeR8?.required).toEqual([
      "errorProjectionR8",
      "visibleReadOnlyForbidden",
      "dailyProjectionNoOracle",
      "idempotencyReasonStructured",
      "unknownErrorsRedacted",
      "syncAndInputErrorProjectionR8",
      "tagAndSlugCollisionR8",
      "queryContractR8",
      "outlineAndQueryContractR8",
      "displayAndAuditParityR8",
      "outlineKindRejectedAllThreeEntries",
      "outlineCycleHandledConsistently",
      "outlineTrustTierSseAndRestoreParity",
      "metadataVersionConflictUniform",
      "revisionDiffAndAuditParity",
    ]);

    const w2R8Evidence = {
      control: true,
      checks: {
        errorProjectionR8: true,
        visibleReadOnlyForbidden: true,
        dailyProjectionNoOracle: true,
        idempotencyReasonStructured: true,
        unknownErrorsRedacted: true,
        syncAndInputErrorProjectionR8: true,
        tagAndSlugCollisionR8: true,
        queryContractR8: true,
      },
    };
    expect(assessEvidence(w2R8Evidence, probeR8!.required, true)).toBe("BLOCKED");

    const probe9 = SERVER_PROBES.get("server-sync-v3-1");
    expect(probe9?.required).toEqual([
      "unauthenticatedRejectedBeforeProtocolCheck",
      "pushOldEnvelopeAndLegacyOpMismatchFirst",
      "pushValidVersionBadOpValidationError",
      "pullOldRangeAndLegacyBodyMismatchFirst",
      "checksumsOldVersionMismatchFirst",
      "clientD5BlocksWithoutDeadLetter",
    ]);

    const probe8 = SERVER_PROBES.get("server-mcp-cli-1");
    expect(probe8?.required).toEqual([
      "normalizedSlugStrictNoSuffix",
      "crossSpaceAndTrashSemantics",
      "mcpUpsertOver500Docs",
      "concurrentUpsertRetrySingleWinner",
      "hiddenSlugConflictNoLeak",
    ]);

    const probe18 = SERVER_PROBES.get("server-mcp-cli-4");
    expect(probe18?.required).toEqual([
      "hookTimesOutOnHangingServer",
      "hookReleasesResourcesAndStdin",
      "hookNonCriticalExitsZeroWithEmptyOutput",
      "writeTimeoutReportedUnknownNotSuccess",
    ]);

    const probeR10 = SERVER_PROBES.get("R10");
    expect(probeR10?.required).toEqual([
      "sdkRequestAndBodyDeadline",
      "sseConnectIdleAndAbortBounded",
      "ssrfAndAiStreamBounded",
      "realtimeAndMcpCleanup",
      "clipperNestedFetchBounded",
      "restUnknownErrorRedacted",
      "mcpErrorAndWakeRedacted",
      "syncUnknownErrorRedacted",
      "structuredErrorCategoriesAligned",
      "userFacingErrorLocalizedNoRawLeak",
      "diagnosticsRedactedAndSeparable",
    ]);
    const b6OnlyR10Evidence = {
      control: true,
      checks: {
        sdkRequestAndBodyDeadline: true,
        sseConnectIdleAndAbortBounded: true,
        ssrfAndAiStreamBounded: true,
        realtimeAndMcpCleanup: true,
        clipperNestedFetchBounded: true,
      },
    };
    expect(assessEvidence(b6OnlyR10Evidence, probeR10!.required, true)).toBe("BLOCKED");
  });

  test("F-P1-23 verifyErrorProjection passes auditRollbackDenyAndHidden with default FORBIDDEN and explicit purgeCreated HARD_DELETE_BLOCKED", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { verifyErrorProjection } = await import(
      "../apps/server/src/release-probes/error-projection.ts"
    );
    const dir = mkdtempSync(join(tmpdir(), "inkade-error-projection-"));
    try {
      const result = await verifyErrorProjection(dir);
      expect(result.serverMcpCli3).toMatchObject({
        control: true,
        checks: {
          docRestDenyAndHidden: true,
          taskRestDenyAndHidden: true,
          objectRestAndMcpDenyAndHidden: true,
          mcpNoDocTaskHardDeleteBypass: true,
          syncHardDeleteConsistent: true,
          auditRollbackDenyAndHidden: true,
        },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});

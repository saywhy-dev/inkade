import { describe, expect, test } from "bun:test";
import {
  assertIsolatedTestDevice,
  assessMobileReleaseEvidence,
  MOBILE_RELEASE_SCENARIO_PROBES,
  type MobileReleaseEvidence,
} from "./verify-mobile-release.ts";

const CANDIDATE = {
  head: "a".repeat(40),
  sourceTree: "b".repeat(40),
};

const VALID_APK_SHA = "c".repeat(64);

function buildPassingScenarioChecks(scenario: string): Record<string, boolean> {
  const probe = MOBILE_RELEASE_SCENARIO_PROBES.get(scenario);
  if (!probe) throw new Error(`Unknown mobile scenario: ${scenario}`);
  const checks: Record<string, boolean> = {};
  for (const key of probe.required) {
    checks[key] = true;
  }
  return checks;
}

function buildValidEvidence(overrides: Partial<MobileReleaseEvidence> = {}): MobileReleaseEvidence {
  return {
    schemaVersion: 1,
    head: CANDIDATE.head,
    sourceTree: CANDIDATE.sourceTree,
    apkSha256: VALID_APK_SHA,
    device: "emulator-5588",
    avdName: "InkadeA1",
    control: true,
    collectedAt: "2026-12-20T01:00:00.000Z",
    scenarios: {
      "mobile-android-1": {
        control: true,
        checks: buildPassingScenarioChecks("mobile-android-1"),
      },
      "mobile-android-3": {
        control: true,
        checks: buildPassingScenarioChecks("mobile-android-3"),
      },
      "mobile-android-2": {
        control: true,
        checks: buildPassingScenarioChecks("mobile-android-2"),
      },
      "mobile-android-4": {
        control: true,
        checks: buildPassingScenarioChecks("mobile-android-4"),
      },
    },
    ...overrides,
  };
}

describe("verify-mobile-release evidence validation and device guardrails", () => {
  test("passes when candidate HEAD, sourceTree, APK digest, control, and all required checks match", () => {
    const evidence = buildValidEvidence();
    for (const scenario of [
      "mobile-android-1",
      "mobile-android-3",
      "mobile-android-2",
      "mobile-android-4",
    ]) {
      expect(assessMobileReleaseEvidence(evidence, CANDIDATE, scenario, true)).toMatchObject({
        status: "PASS",
      });
    }
  });

  test("blocks on dirty candidate, HEAD mismatch, sourceTree mismatch, or missing control", () => {
    const evidence = buildValidEvidence();
    expect(assessMobileReleaseEvidence(evidence, CANDIDATE, "mobile-android-3", false)).toMatchObject({
      status: "BLOCKED",
      reason: "dirty-or-changed-candidate",
    });
    expect(
      assessMobileReleaseEvidence(
        buildValidEvidence({ head: "d".repeat(40) }),
        CANDIDATE,
        "mobile-android-3",
        true,
      ),
    ).toMatchObject({
      status: "BLOCKED",
      reason: "mobile-evidence-head-mismatch",
    });
    expect(
      assessMobileReleaseEvidence(
        buildValidEvidence({ sourceTree: "e".repeat(40) }),
        CANDIDATE,
        "mobile-android-3",
        true,
      ),
    ).toMatchObject({
      status: "BLOCKED",
      reason: "mobile-evidence-source-tree-mismatch",
    });
    expect(
      assessMobileReleaseEvidence(
        buildValidEvidence({ control: false }),
        CANDIDATE,
        "mobile-android-3",
        true,
      ),
    ).toMatchObject({
      status: "BLOCKED",
      reason: "missing-mobile-evidence-control",
    });
  });

  test("blocks on invalid apkSha256, missing required checks, or non-boolean check values", () => {
    expect(
      assessMobileReleaseEvidence(
        buildValidEvidence({ apkSha256: "not-a-sha256" }),
        CANDIDATE,
        "mobile-android-2",
        true,
      ),
    ).toMatchObject({
      status: "BLOCKED",
      reason: "invalid-mobile-apk-sha256",
    });

    const incompleteChecks = buildPassingScenarioChecks("mobile-android-4");
    delete incompleteChecks.landscapeNotchControlsClear;
    expect(
      assessMobileReleaseEvidence(
        buildValidEvidence({
          scenarios: {
            "mobile-android-4": { control: true, checks: incompleteChecks },
          },
        }),
        CANDIDATE,
        "mobile-android-4",
        true,
      ),
    ).toMatchObject({
      status: "BLOCKED",
      reason: "incomplete-mobile-scenario-checks",
    });

    const nonBoolChecks = {
      ...buildPassingScenarioChecks("mobile-android-2"),
      coldDeepLinkWithParams: "true" as unknown as boolean,
    };
    expect(
      assessMobileReleaseEvidence(
        buildValidEvidence({
          scenarios: {
            "mobile-android-2": { control: true, checks: nonBoolChecks },
          },
        }),
        CANDIDATE,
        "mobile-android-2",
        true,
      ),
    ).toMatchObject({
      status: "BLOCKED",
      reason: "non-boolean-mobile-check",
    });
  });

  test("fails when any single scenario check is explicitly false even if other checks are missing", () => {
    expect(
      assessMobileReleaseEvidence(
        buildValidEvidence({
          scenarios: {
            "mobile-android-3": {
              control: true,
              checks: { remoteEditVisibleForeground: false },
            },
          },
        }),
        CANDIDATE,
        "mobile-android-3",
        true,
      ),
    ).toMatchObject({
      status: "FAIL",
      reason: "mobile-scenario-check-failed",
    });
  });

  test("rejects emulator-5554 and non-emulator physical device serials", () => {
    expect(() => assertIsolatedTestDevice("emulator-5554", "InkadeA1")).toThrow(/5554|forbidden/i);
    expect(() => assertIsolatedTestDevice(" 127.0.0.1:5554 ", "InkadeA1")).toThrow(/5554|forbidden|emulator/i);
    expect(() => assertIsolatedTestDevice("R5CR123456X", "InkadeA1")).toThrow(/emulator/i);
    expect(() => assertIsolatedTestDevice("", "InkadeA1")).toThrow(/device/i);
    expect(() => assertIsolatedTestDevice("emulator-5588", "InkadeA1")).not.toThrow();
    expect(() => assertIsolatedTestDevice("emulator-5590", "InkadeA1")).not.toThrow();

    expect(
      assessMobileReleaseEvidence(
        buildValidEvidence({ device: "emulator-5554" }),
        CANDIDATE,
        "mobile-android-1",
        true,
      ),
    ).toMatchObject({
      status: "BLOCKED",
      reason: "forbidden-or-invalid-mobile-device",
    });
  });
});

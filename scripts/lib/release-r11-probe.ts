import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "./exec-parallel.ts";

type GateStatus = "PASS" | "FAIL" | "BLOCKED";

interface R11TestSpec {
  readonly testFile: string;
  readonly testName: string;
}

const R11_WEB_TESTS: readonly R11TestSpec[] = [
  {
    testFile: "packages/editor/src/article/article-markdown-roundtrip.test.ts",
    testName:
      "satisfies 2-save fixed point and semantics for <, &, pipes, and <br> in well-formed tables",
  },
  {
    testFile: "packages/editor/src/article/article-markdown-roundtrip.test.ts",
    testName:
      "preserves every malformed or ragged table byte-for-byte with E(S) === S and E(E(S)) === S",
  },
  {
    testFile: "packages/editor/src/article/article-markdown-roundtrip.test.ts",
    testName:
      "keeps ragged table edits verbatim without double-escaping when still ragged and upgrades when fixed",
  },
  {
    testFile: "packages/editor/src/article/article-markdown-roundtrip.test.ts",
    testName:
      "renders table <br> cleanly and protects ragged tables with zero XSS in ArticleReader and HTML export",
  },
];

const R11_MOBILE_TESTS: readonly R11TestSpec[] = [
  {
    testFile: "packages/editor-host/src/mobile-editor-table-roundtrip.test.ts",
    testName:
      "flushes well-formed tables idempotently via ArticleEditor handle and renders <br> safely in ArticleReader",
  },
  {
    testFile: "packages/editor-host/src/mobile-editor-table-roundtrip.test.ts",
    testName:
      "preserves malformed and tail-ragged tables verbatim across mobile ArticleEditor flush and ArticleReader",
  },
];

export type R11ProbeRunner = (
  testFile: string,
  testName: string,
) => {
  readonly status: GateStatus;
  readonly reason?: string | undefined;
  readonly rawXml: string | null;
  readonly reportSha256?: string | undefined;
};

export interface R11TableFidelityOutcome {
  readonly evidence: {
    readonly control: boolean;
    readonly surface: string;
    readonly checks: Record<string, boolean>;
    readonly webSuiteSha256s: readonly string[];
    readonly mobileSuiteSha256s: readonly string[];
    readonly mobileBundleParitySha256: string;
  };
  readonly digestPayload: string;
  readonly reason?: string | undefined;
}

function summarizeGroup(
  specs: readonly R11TestSpec[],
  runSingle: R11ProbeRunner,
): { readonly status: GateStatus; readonly sha256s: readonly string[]; readonly rawXmls: readonly (string | null)[]; readonly reason?: string | undefined } {
  const sha256s: string[] = [];
  const rawXmls: (string | null)[] = [];
  let status: GateStatus = "PASS";
  let reason: string | undefined;
  for (const spec of specs) {
    const res = runSingle(spec.testFile, spec.testName);
    rawXmls.push(res.rawXml);
    if (res.reportSha256) sha256s.push(res.reportSha256);
    if (res.status === "FAIL") {
      status = "FAIL";
      reason ??= res.reason ?? "r11-test-failed";
    } else if (res.status === "BLOCKED" && status !== "FAIL") {
      status = "BLOCKED";
      reason ??= res.reason ?? "r11-test-blocked";
    }
  }
  return { status, sha256s, rawXmls, reason };
}

function runMobileEditorParityCheck(): { readonly status: GateStatus; readonly digest: string; readonly reason?: string | undefined } {
  const root = mkdtempSync(join(tmpdir(), "inkade-release-r11-"));
  try {
    const child = spawnSync(
      process.execPath,
      ["run", "apps/mobile/scripts/verify-mobile-editor-bundle.ts"],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        timeout: 30_000,
        killSignal: "SIGKILL",
        env: { ...process.env, TMPDIR: root },
      },
    );
    const combined = `${child.stdout}\n${child.stderr}`;
    const digest = createHash("sha256").update(combined).digest("hex");
    if (child.error) {
      return { status: "BLOCKED", digest, reason: `verify-mobile-editor ${child.error.name}` };
    }
    if (child.status !== 0) {
      return { status: "FAIL", digest, reason: `verify-mobile-editor exited ${child.status}` };
    }
    const parityMatched = combined.includes("[verify:mobile-editor] parity ");
    return parityMatched
      ? { status: "PASS", digest }
      : { status: "BLOCKED", digest, reason: "missing-mobile-editor-parity-marker" };
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}

function applyCheck(checks: Record<string, boolean>, key: string, status: GateStatus): void {
  if (status === "PASS") checks[key] = true;
  else if (status === "FAIL") checks[key] = false;
}

export function runR11TableFidelityProbe(runSingle: R11ProbeRunner): R11TableFidelityOutcome {
  const web = summarizeGroup(R11_WEB_TESTS, runSingle);
  const mobile = summarizeGroup(R11_MOBILE_TESTS, runSingle);
  const parity = runMobileEditorParityCheck();
  const checks: Record<string, boolean> = {};
  applyCheck(checks, "webEditorTableRoundtrip", web.status);
  applyCheck(checks, "mobileEditorHostTableRoundtrip", mobile.status);
  applyCheck(checks, "mobileEditorBundleParity", parity.status);
  const control = web.status !== "BLOCKED" && mobile.status !== "BLOCKED" && parity.status !== "BLOCKED";
  const reason = web.reason ?? mobile.reason ?? parity.reason;
  const digestPayload = JSON.stringify({
    webRawXmls: web.rawXmls,
    mobileRawXmls: mobile.rawXmls,
    mobileBundleParitySha256: parity.digest,
  });
  return {
    evidence: {
      control,
      surface: "editor + mobile-editor-parity",
      checks,
      webSuiteSha256s: web.sha256s,
      mobileSuiteSha256s: mobile.sha256s,
      mobileBundleParitySha256: parity.digest,
    },
    digestPayload,
    reason,
  };
}

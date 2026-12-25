import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const COMPUTE_JOB_SMOKE_MAX_PEAK_RSS_BYTES = 240 * 1024 * 1024;
const COMPUTE_JOB_DOCX_MAX_PEAK_RSS_BYTES = 320 * 1024 * 1024;

export interface ComputeJobSelfInvocationResult {
  readonly peakRssBytes: number;
  readonly docxPeakRssBytes: number;
  readonly envelope: Readonly<Record<string, unknown>>;
}

export type SidecarEntryCompiler = (
  entryPath: string,
  outPath: string,
  target?: string,
) => Promise<void>;

/**
 * Executes a compiled binary's `--compute-job export <noop>` and real 1,800-section
 * `--compute-job export <docx>` self-invocations with cwd `/` from an isolated data dir and
 * asserts: exit=0, `ok:true`, `summary.serverEntryLoaded === false`, noop `peakRssBytes <= 240 MiB`,
 * docx `peakRssBytes <= 320 MiB`, and no `sidecar.lock`.
 */
export async function assertComputeJobSelfInvocation(
  binaryPath: string,
  tempRoot: string,
): Promise<ComputeJobSelfInvocationResult> {
  const invocationDir = mkdtempSync(join(tempRoot, "compute-self-invocation-"));
  const reqPath = join(invocationDir, "compute-noop-request.json");
  const envelopePath = join(invocationDir, "compute-noop-envelope.json");
  const computeDataDir = join(invocationDir, "compute-data");
  writeFileSync(reqPath, JSON.stringify({ v: 1, kind: "export", op: "noop", jobId: "smoke-noop" }));
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== "INKADE_COMPUTE_ENVELOPE_FD") env[key] = value;
  }
  env.INKADE_COMPUTE_ENVELOPE_PATH = envelopePath;
  env.INKADE_DATA_DIR = computeDataDir;
  env.INKADE_DB_PATH = join(computeDataDir, "inkade.db");
  const proc = Bun.spawn([binaryPath, "--compute-job", "export", reqPath], {
    cwd: process.platform === "win32" ? tempRoot : "/",
    env,
    stdout: "ignore",
    stderr: "pipe",
  });
  const exitCode = await proc.exited;
  const stderrText = await new Response(proc.stderr).text();
  if (exitCode !== 0) {
    throw new Error(`Compiled sidecar --compute-job self invocation failed (${exitCode}):\n${stderrText}`);
  }
  const lockPath = join(computeDataDir, "sidecar.lock");
  if (existsSync(lockPath)) {
    throw new Error(`Compiled sidecar --compute-job unexpectedly created sidecar.lock at ${lockPath}`);
  }
  const envelopeText = existsSync(envelopePath) ? readFileSync(envelopePath, "utf8") : "";
  let envelope: unknown;
  try {
    envelope = JSON.parse(envelopeText);
  } catch {
    throw new Error(`Compiled sidecar --compute-job emitted invalid envelope JSON: ${envelopeText}`);
  }
  if (
    typeof envelope !== "object" ||
    envelope === null ||
    !("ok" in envelope) ||
    envelope.ok !== true ||
    !("jobId" in envelope) ||
    envelope.jobId !== "smoke-noop"
  ) {
    throw new Error(`Compiled sidecar --compute-job emitted invalid envelope: ${envelopeText}`);
  }
  const envelopeRecord = envelope as Record<string, unknown>;
  const summary = envelopeRecord.summary;
  if (typeof summary !== "object" || summary === null || Array.isArray(summary)) {
    throw new Error(`Compiled sidecar --compute-job emitted envelope without summary object: ${envelopeText}`);
  }
  const summaryRecord = summary as Record<string, unknown>;
  if (summaryRecord.probe !== "ok") {
    throw new Error(`Compiled sidecar --compute-job noop summary.probe=${String(summaryRecord.probe)} (expected "ok"): ${envelopeText}`);
  }
  const serverEntryLoaded = summaryRecord.serverEntryLoaded;
  if (serverEntryLoaded !== false) {
    throw new Error(`Compiled sidecar --compute-job summary.serverEntryLoaded=${String(serverEntryLoaded)} (expected false): the compute entry must not evaluate the server entry`);
  }
  const peakRssBytes = envelopeRecord.peakRssBytes;
  if (typeof peakRssBytes !== "number" || !Number.isFinite(peakRssBytes) || peakRssBytes <= 0) {
    throw new Error(`Compiled sidecar --compute-job reported invalid peakRssBytes: ${String(peakRssBytes)}`);
  }
  if (peakRssBytes > COMPUTE_JOB_SMOKE_MAX_PEAK_RSS_BYTES) {
    throw new Error(`Compiled sidecar --compute-job peakRssBytes=${peakRssBytes} (${(peakRssBytes / (1024 * 1024)).toFixed(2)} MiB) exceeds ${COMPUTE_JOB_SMOKE_MAX_PEAK_RSS_BYTES / (1024 * 1024)} MiB; server modules may have been loaded`);
  }

  // Real 1,800-section DOCX smoke check ensures the lazy DOCX bundle stays within the 320 MiB cap.
  const docxInPath = join(invocationDir, "compute-docx-input.json");
  const docxOutPath = join(invocationDir, "compute-docx-output.docx");
  const docxReqPath = join(invocationDir, "compute-docx-request.json");
  const docxEnvelopePath = join(invocationDir, "compute-docx-envelope.json");
  const largeMd =
    "# Large Docx\n\n" +
    Array.from({ length: 1800 }, (_, i) => `## Sec ${i}\n\nPara ${i} **bold** \`code\`.\n`).join("\n");
  writeFileSync(docxInPath, JSON.stringify({ title: "Large Docx", markdown: largeMd }));
  writeFileSync(
    docxReqPath,
    JSON.stringify({
      v: 1,
      kind: "export",
      op: "docx",
      jobId: "smoke-docx",
      inputPath: docxInPath,
      outputPath: docxOutPath,
    }),
  );
  const docxEnv: Record<string, string> = { ...env, INKADE_COMPUTE_ENVELOPE_PATH: docxEnvelopePath };
  const docxProc = Bun.spawn([binaryPath, "--compute-job", "export", docxReqPath], {
    cwd: process.platform === "win32" ? tempRoot : "/",
    env: docxEnv,
    stdout: "ignore",
    stderr: "pipe",
  });
  const docxExit = await docxProc.exited;
  const docxStderr = await new Response(docxProc.stderr).text();
  if (docxExit !== 0) {
    throw new Error(`Compiled sidecar --compute-job export docx failed (${docxExit}):\n${docxStderr}`);
  }
  const docxEnvelopeText = existsSync(docxEnvelopePath) ? readFileSync(docxEnvelopePath, "utf8") : "";
  let docxEnvelope: unknown;
  try {
    docxEnvelope = JSON.parse(docxEnvelopeText);
  } catch {
    throw new Error(`Compiled sidecar --compute-job export docx emitted invalid envelope JSON: ${docxEnvelopeText}`);
  }
  const docxRecord = docxEnvelope as Record<string, unknown>;
  const docxPeakRssBytes = docxRecord.peakRssBytes;
  if (
    docxRecord.ok !== true ||
    docxRecord.jobId !== "smoke-docx" ||
    typeof docxPeakRssBytes !== "number" ||
    !Number.isFinite(docxPeakRssBytes) ||
    docxPeakRssBytes <= 0
  ) {
    throw new Error(`Compiled sidecar --compute-job export docx emitted invalid envelope: ${docxEnvelopeText}`);
  }
  if (docxPeakRssBytes > COMPUTE_JOB_DOCX_MAX_PEAK_RSS_BYTES) {
    throw new Error(
      `Compiled sidecar --compute-job export docx peakRssBytes=${docxPeakRssBytes} (${(docxPeakRssBytes / (1024 * 1024)).toFixed(2)} MiB) exceeds ${COMPUTE_JOB_DOCX_MAX_PEAK_RSS_BYTES / (1024 * 1024)} MiB`,
    );
  }
  console.log(`[build-sidecar --smoke] --compute-job self invocation verified (exit=0, ok=true, serverEntryLoaded=false, noopPeakRss=${(peakRssBytes / (1024 * 1024)).toFixed(2)} MiB, docxPeakRss=${(docxPeakRssBytes / (1024 * 1024)).toFixed(2)} MiB, sidecar.lock=absent)`);
  return { peakRssBytes, docxPeakRssBytes, envelope: envelopeRecord };
}

/**
 * Negative controls for the desktop smoke gate: a fake entry that statically imports the full
 * server entrypoint before dispatching `--compute-job` must fail both the static boundary check
 * and the compiled-binary runtime assertion (`summary.serverEntryLoaded === true`).
 */
export async function runSidecarNegativeBoundaryControlsImpl(params: {
  readonly tempRoot: string;
  readonly target: string | undefined;
  readonly serverEntryModule: string;
  readonly computeJobEntry: string;
  readonly verifyStaticBoundary: (entryPath: string) => readonly string[];
  readonly binaryName: string;
  readonly compileEntry: SidecarEntryCompiler;
}): Promise<void> {
  const {
    tempRoot,
    target,
    serverEntryModule,
    computeJobEntry,
    verifyStaticBoundary,
    binaryName,
    compileEntry,
  } = params;
  const controlDir = mkdtempSync(join(tempRoot, "sidecar-negative-control-"));
  const fakeEntryPath = join(controlDir, "fake-sidecar-entry.ts");
  const fakeEntrySource = [
    `import { startServer } from ${JSON.stringify(serverEntryModule)};`,
    'if (process.argv[2] === "--compute-job") {',
    `  const { runComputeJobCli } = await import(${JSON.stringify(computeJobEntry)});`,
    "  process.exit(await runComputeJobCli(process.argv.slice(3)));",
    "}",
    "await startServer();",
    "",
  ].join("\n");
  writeFileSync(fakeEntryPath, fakeEntrySource);

  let staticError: Error | null = null;
  try {
    verifyStaticBoundary(fakeEntryPath);
  } catch (err) {
    staticError = err instanceof Error ? err : new Error(String(err));
  }
  if (staticError === null) {
    throw new Error(
      "Sidecar negative control failed: static boundary check accepted an entry statically importing index.ts",
    );
  }
  console.log(`[build-sidecar --smoke] Negative control rejected statically: ${staticError.message}`);

  const fakeBinaryPath = join(controlDir, binaryName);
  await compileEntry(fakeEntryPath, fakeBinaryPath, target);
  let runtimeError: Error | null = null;
  try {
    await assertComputeJobSelfInvocation(fakeBinaryPath, tempRoot);
  } catch (err) {
    runtimeError = err instanceof Error ? err : new Error(String(err));
  }
  if (runtimeError === null) {
    throw new Error(
      "Sidecar negative control failed: runtime self-invocation accepted an entry that loaded the server entry",
    );
  }
  if (!runtimeError.message.includes("serverEntryLoaded=true")) {
    throw new Error(`Sidecar negative control failed for an unexpected reason: ${runtimeError.message}`);
  }
  console.log(`[build-sidecar --smoke] Negative control rejected at runtime: ${runtimeError.message}`);
}

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import corePackageJson from "../package.json" with { type: "json" };
import * as coreRoot from "./index.ts";
import * as corePure from "./pure.ts";
import * as coreWorkerSafe from "./worker-safe.ts";
import * as embedBridge from "./embed-bridge.ts";
import * as mobileBridgeEntry from "./mobile-bridge-entry.ts";
import { BLOB_EXTRACTION_ERROR_CODES as openObjectBlobCodes } from "./open-objects/types.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../..");

interface MetafileSummary {
  readonly inputCount: number;
  readonly rawBytes: number;
  readonly inputs: readonly string[];
}

async function inspectBundleMetafile(
  entryPath: string,
  target: "browser" | "bun",
): Promise<MetafileSummary> {
  const tempDir = mkdtempSync(join(tmpdir(), "inkade-bridge-meta-"));
  const stdoutPath = join(tempDir, "stdout.json");
  const stderrPath = join(tempDir, "stderr.txt");
  const script = `
    import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
    import { tmpdir } from "node:os";
    import { join } from "node:path";
    const outdir = mkdtempSync(join(tmpdir(), "inkade-bridge-out-"));
    try {
      const consumer = join(outdir, "consumer.ts");
      writeFileSync(
        consumer,
        \`import * as mod from \${JSON.stringify(${JSON.stringify(entryPath)})}; export const all = mod;\\n\`,
        "utf8",
      );
      const result = await Bun.build({
        entrypoints: [consumer],
        outdir,
        target: ${JSON.stringify(target)},
        format: "esm",
        metafile: true,
      });
      if (!result.success) {
        console.error(JSON.stringify(result.logs));
        process.exit(1);
      }
      const code = await result.outputs[0].text();
      console.log(JSON.stringify({
        inputCount: Object.keys(result.metafile.inputs).length,
        rawBytes: Buffer.byteLength(code, "utf8"),
        inputs: Object.keys(result.metafile.inputs),
      }));
    } finally {
      rmSync(outdir, { recursive: true, force: true });
    }
  `;
  try {
    const proc = Bun.spawnSync([process.execPath, "-e", script], {
      cwd: REPO_ROOT,
      stdout: Bun.file(stdoutPath),
      stderr: Bun.file(stderrPath),
    });
    if (proc.exitCode !== 0) {
      const stderr = await Bun.file(stderrPath).text();
      throw new Error(
        `Bun.build metafile probe failed for ${entryPath} (exit=${proc.exitCode}): ${stderr}`,
      );
    }
    return JSON.parse(await Bun.file(stdoutPath).text()) as MetafileSummary;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe("@inkade/core bridge subpaths and worker-safe blob codes", () => {
  test("declares ./embed-bridge and ./mobile-bridge subpaths in packages/core/package.json", () => {
    expect(corePackageJson.exports["./embed-bridge"]).toBe("./src/embed-bridge.ts");
    expect(corePackageJson.exports["./mobile-bridge"]).toBe("./src/mobile-bridge-entry.ts");
  });

  test("removes embed-bridge and mobile-bridge value exports from @inkade/core root barrel", () => {
    const removedSymbols = [
      "EMBED_HOST_CAPABILITIES",
      "EMBED_SAVE_STATES",
      "INKADE_EMBED_PROTOCOL",
      "embedCommandInputSchema",
      "embedShellEventInputSchema",
      "embedTicketExchangeInputSchema",
      "embedTicketResponseSchema",
      "hostToInkadeMessageSchema",
      "inkadeToHostMessageSchema",
      "parseHostToInkadeMessage",
      "parseInkadeToHostMessage",
      "MOBILE_BRIDGE_AUTH_MISMATCH_REASONS",
      "MOBILE_BRIDGE_PROTOCOL_VERSION",
      "MOBILE_CANVAS_MODES",
      "MOBILE_CAPTURE_TARGETS",
      "MOBILE_EDITOR_COMMANDS",
      "MOBILE_PAPER_MODES",
      "MOBILE_PDF_STUDY_VIEWS",
      "MOBILE_SELECTION_INTENTS",
      "mobileBridgeSessionTokenSchema",
      "mobileCanvasThemePayloadSchema",
      "mobileCanvasToHostMessageSchema",
      "mobileHostToCanvasMessageSchema",
      "parseMobileCanvasMessage",
      "parseMobileCanvasMessageEnvelope",
      "parseMobileHostMessage",
      "postMobileCanvasBridgeMessage",
      "registerMobileCanvasMessageSink",
    ] as const;

    const rootRecord = coreRoot as Readonly<Record<string, unknown>>;
    for (const name of removedSymbols) {
      expect(name in rootRecord, `${name} must not be exported from @inkade/core root`).toBe(false);
    }
  });

  test("exposes complete embed-bridge and mobile-bridge APIs on dedicated subpaths", () => {
    expect(
      embedBridge.parseHostToInkadeMessage({
        protocol: embedBridge.INKADE_EMBED_PROTOCOL,
        type: "host.navigate",
        payload: { path: "/library" },
      })?.type,
    ).toBe("host.navigate");
    expect(embedBridge.parseHostToInkadeMessage({ protocol: "wrong", type: "host.navigate" })).toBeNull();
    expect(embedBridge.EMBED_HOST_CAPABILITIES.values).toContain("spawn_thread");

    expect(mobileBridgeEntry.MOBILE_CANVAS_MODES.values).toEqual(["read", "edit"]);
    expect(
      mobileBridgeEntry.parseMobileCanvasMessage({
        kind: "ready",
        documentId: "doc_1",
        protocolVersion: mobileBridgeEntry.MOBILE_BRIDGE_PROTOCOL_VERSION,
      }),
    ).toEqual({
      kind: "ready",
      documentId: "doc_1",
      protocolVersion: mobileBridgeEntry.MOBILE_BRIDGE_PROTOCOL_VERSION,
    });
    expect(mobileBridgeEntry.parseMobileCanvasMessage({ kind: "unknown" })).toBeNull();
    expect(typeof mobileBridgeEntry.parseMobileCanvasMessageEnvelope).toBe("function");
    expect(typeof mobileBridgeEntry.parseMobileHostMessage).toBe("function");
    expect(typeof mobileBridgeEntry.registerMobileCanvasMessageSink).toBe("function");
    expect(mobileBridgeEntry.mobileCanvasToHostMessageSchema).toBeDefined();
  });

  test("shares single-source BLOB_EXTRACTION_ERROR_CODES across worker-safe, pure, and open-objects", () => {
    expect(coreWorkerSafe.BLOB_EXTRACTION_ERROR_CODES).toBe(openObjectBlobCodes);
    expect(corePure.BLOB_EXTRACTION_ERROR_CODES).toBe(openObjectBlobCodes);
    expect(coreRoot.BLOB_EXTRACTION_ERROR_CODES).toBe(openObjectBlobCodes);
    expect(coreWorkerSafe.BLOB_EXTRACTION_ERROR_CODES.values).toEqual([
      "EXTRACTION_TIMEOUT",
      "EXTRACTION_LIMIT_EXCEEDED",
      "EXTRACTION_UNSUPPORTED",
      "EXTRACTION_FAILED",
    ]);
  });

  test("keeps worker-safe.ts and server processor-errors.ts free of zod, unpdf, db, hono, drizzle-orm, and bridge modules", async () => {
    const forbidden = [
      "node_modules/.bun/zod",
      "node_modules/.bun/unpdf",
      "node_modules/.bun/hono",
      "node_modules/.bun/drizzle-orm",
      "packages/db/",
      "@inkade/db",
      "packages/core/src/index.ts",
      "embed-bridge",
      "mobile-bridge",
    ] as const;

    for (const relEntry of [
      "packages/core/src/worker-safe.ts",
      "apps/server/src/services/blob/processor-errors.ts",
    ] as const) {
      const meta = await inspectBundleMetafile(resolve(REPO_ROOT, relEntry), "bun");
      const leaked = meta.inputs.filter((input) =>
        forbidden.some((needle) => input.includes(needle)),
      );
      expect(leaked, `${relEntry} leaked forbidden inputs: ${JSON.stringify(leaked)}`).toEqual([]);
    }
  });
});

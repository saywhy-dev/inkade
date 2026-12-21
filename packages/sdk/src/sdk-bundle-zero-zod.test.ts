import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";

const SDK_SRC_DIR = resolve(import.meta.dir);

const FORBIDDEN_ZOD_MARKERS = ["ZodError", "zod/v4", "safeParseAsync"] as const;

async function bundleSdkEntry(relEntry: string): Promise<{
  readonly code: string;
  readonly rawBytes: number;
  readonly gzipBytes: number;
}> {
  const entryPath = resolve(SDK_SRC_DIR, relEntry);
  // Run `Bun.build` in a clean subprocess so `bunfig.toml` test preload never alters bundling.
  // Never mark `zod` external — the assertion below proves it is truly absent from the graph.
  const proc = Bun.spawn(
    [
      process.execPath,
      "-e",
      `const r = await Bun.build({ entrypoints: [${JSON.stringify(entryPath)}], target: "browser", minify: true, format: "esm", external: ["react", "@tanstack/react-query"] });
if (!r.success) { console.error(JSON.stringify(r.logs)); process.exit(1); }
const code = await r.outputs[0].text();
process.stdout.write(code);`,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [code, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(`Bun.build failed for ${relEntry}: ${stderr}`);
  }
  return {
    code,
    rawBytes: Buffer.byteLength(code, "utf8"),
    gzipBytes: gzipSync(Buffer.from(code, "utf8")).byteLength,
  };
}

describe("@inkade/sdk zero-zod bundle guard", () => {
  test("sdk root (src/index.ts) and embed (src/embed.ts) ship zero zod modules", async () => {
    const rootBundle = await bundleSdkEntry("index.ts");
    const embedBundle = await bundleSdkEntry("embed.ts");

    const rootLeaked = FORBIDDEN_ZOD_MARKERS.filter((m) => rootBundle.code.includes(m));
    const embedLeaked = FORBIDDEN_ZOD_MARKERS.filter((m) => embedBundle.code.includes(m));

    console.log(
      `[sdk-bundle] index.ts: raw=${rootBundle.rawBytes}B (${(rootBundle.rawBytes / 1024).toFixed(1)} KiB) gzip=${rootBundle.gzipBytes}B (${(rootBundle.gzipBytes / 1024).toFixed(1)} KiB) zodLeaked=${JSON.stringify(rootLeaked)}`,
    );
    console.log(
      `[sdk-bundle] embed.ts: raw=${embedBundle.rawBytes}B (${(embedBundle.rawBytes / 1024).toFixed(1)} KiB) gzip=${embedBundle.gzipBytes}B (${(embedBundle.gzipBytes / 1024).toFixed(1)} KiB) zodLeaked=${JSON.stringify(embedLeaked)}`,
    );

    expect(rootLeaked).toEqual([]);
    expect(embedLeaked).toEqual([]);
  });
});

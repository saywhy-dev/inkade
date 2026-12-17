import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInkadeApp } from "../../apps/server/src/app.ts";
import { buildRichDatasetSpec } from "../fixtures/datasets/rich/spec.ts";
import { seedRichDataset } from "../fixtures/datasets/rich/seed.ts";
import { validateRichDatasetParity } from "../fixtures/datasets/rich/validate.ts";
import { seedE2EDataset } from "../fixtures/datasets/e2e-dataset.ts";
import type { DatasetLocale } from "../fixtures/datasets/types.ts";

async function withTempApp<T>(
  fn: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const previousLogLevel = process.env.INKADE_LOG_LEVEL;
  process.env.INKADE_LOG_LEVEL = "silent";
  const tempDir = mkdtempSync(join(tmpdir(), "inkade-dataset-test-"));
  const instance = createInkadeApp({
    dbPath: join(tempDir, "inkade.db"),
    dataDir: tempDir,
    localAutoAuth: true,
    enableBriefingScheduler: false,
    enableCalendarRefreshScheduler: false,
    backupBeforeMigration: false,
  });
  await instance.ready;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, srv) => instance.fetch(req, srv),
    idleTimeout: 120,
  });
  try {
    return await fn(`http://127.0.0.1:${server.port}`);
  } finally {
    await server.stop(true);
    await instance.shutdown({ graceMs: 0 });
    rmSync(tempDir, { recursive: true, force: true });
    if (previousLogLevel === undefined) delete process.env.INKADE_LOG_LEVEL;
    else process.env.INKADE_LOG_LEVEL = previousLogLevel;
  }
}

describe("fixture dataset library", () => {
  test("rich en-US and zh-CN datasets are structurally identical and internally valid", () => {
    const report = validateRichDatasetParity();
    expect(report.issues).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.counts["en-US"]).toEqual(report.counts["zh-CN"]);
    expect(report.counts["en-US"]?.docs).toBeGreaterThanOrEqual(27);
    expect(report.counts["en-US"]?.tasks).toBeGreaterThanOrEqual(35);
  });

  test("zh-CN dataset content differs from en-US while keeping stable keys and references", () => {
    const en = buildRichDatasetSpec("en-US");
    const zh = buildRichDatasetSpec("zh-CN");
    expect(en.docs.map((doc) => doc.key)).toEqual(zh.docs.map((doc) => doc.key));
    expect(en.docs[0]?.title).not.toBe(zh.docs[0]?.title);
    expect(zh.docs.every((doc) => /[\u4e00-\u9fff]/u.test(doc.title))).toBe(true);
    expect(en.tasks.map((task) => task.key)).toEqual(zh.tasks.map((task) => task.key));
    expect(zh.tasks.every((task) => /[\u4e00-\u9fff]/u.test(task.title))).toBe(true);
  });

  for (const locale of ["en-US", "zh-CN"] as const satisfies readonly DatasetLocale[]) {
    test(`rich dataset seeds cleanly for ${locale}`, async () => {
      await withTempApp(async (baseUrl) => {
        const result = await seedRichDataset({ baseUrl, locale });
        expect(result.warnings).toEqual([]);
        expect(result.manifest.locale).toBe(locale);
        expect(result.manifest.counts.docs).toBe(27);
        expect(result.manifest.counts.tasks).toBe(35);
        expect(result.manifest.counts.objects).toBe(15);
        expect(result.manifest.counts.threads).toBe(6);
        expect(Object.keys(result.manifest.docs)).toHaveLength(27);
      });
    });
  }

  test("e2e dataset seeds in zh-CN for isolated end-to-end tests", async () => {
    await withTempApp(async (baseUrl) => {
      const result = await seedE2EDataset({ baseUrl, locale: "zh-CN" });
      expect(result.warnings).toEqual([]);
      expect(result.manifest.profile).toBe("e2e");
      expect(result.manifest.counts.docs).toBe(4);
      expect(result.manifest.counts.tasks).toBe(3);
    });
  });
});

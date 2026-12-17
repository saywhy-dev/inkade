#!/usr/bin/env bun
/**
 * Unified fixture dataset seeder.
 *
 * Usage:
 *   bun run seed:dataset --profile rich --locale zh-CN --url http://localhost:3456
 *   bun run seed:dataset --profile e2e --locale en-US --url http://localhost:3456
 *   bun run seed:dataset --profile showcase --locale en-US --url http://localhost:3456
 *   bun run seed:dataset --validate
 */
import { parseArgs } from "node:util";
import type { DatasetLocale, DatasetProfile } from "./fixtures/datasets/types.ts";
import { seedE2EDataset } from "./fixtures/datasets/e2e-dataset.ts";
import { seedRichDataset } from "./fixtures/datasets/rich/seed.ts";
import { buildRichDatasetSpec } from "./fixtures/datasets/rich/spec.ts";
import { validateRichDatasetParity } from "./fixtures/datasets/rich/validate.ts";
import { seedShowcase } from "./seed-showcase.ts";

function parseLocale(raw: string | undefined): DatasetLocale {
  if (raw === "zh-CN" || raw === "en-US") return raw;
  throw new Error(`Unsupported locale "${String(raw)}". Use en-US or zh-CN.`);
}

function parseProfile(raw: string | undefined): DatasetProfile {
  if (raw === "rich" || raw === "e2e" || raw === "showcase") return raw;
  throw new Error(`Unsupported profile "${String(raw)}". Use rich, e2e, or showcase.`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      profile: { type: "string" },
      locale: { type: "string" },
      url: { type: "string" },
      workspace: { type: "string" },
      validate: { type: "boolean" },
      json: { type: "boolean" },
    },
    strict: true,
  });

  if (values.validate === true) {
    const report = validateRichDatasetParity();
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exit(1);
    return;
  }

  const profile = parseProfile(typeof values.profile === "string" ? values.profile : "rich");
  const defaultLocale = profile === "e2e" ? "zh-CN" : "en-US";
  const locale = parseLocale(typeof values.locale === "string" ? values.locale : defaultLocale);
  const baseUrl = ((typeof values.url === "string" ? values.url : undefined) ?? process.env.INKADE_BASE_URL ?? "http://localhost:3456").replace(/\/+$/u, "");

  if (profile === "showcase") {
    if (locale !== "en-US") throw new Error("showcase profile is currently English-only; use rich for zh-CN datasets.");
    const workspacePath = (typeof values.workspace === "string" ? values.workspace : undefined) ?? process.cwd();
    const result = await seedShowcase({ baseUrl, workspacePath });
    console.log(JSON.stringify({ profile, locale, result }, null, 2));
    return;
  }

  if (profile === "e2e") {
    const result = await seedE2EDataset({ baseUrl, locale });
    console.log(JSON.stringify({ profile, locale, manifest: result.manifest, warnings: result.warnings }, null, 2));
    return;
  }

  const spec = buildRichDatasetSpec(locale);
  const validation = validateRichDatasetParity();
  if (!validation.ok) throw new Error(`Fixture validation failed:\n${validation.issues.join("\n")}`);
  void spec;
  const result = await seedRichDataset({ baseUrl, locale });
  console.log(JSON.stringify({ profile, locale, manifest: result.manifest, warnings: result.warnings }, null, 2));
}

if (import.meta.main) {
  await main();
}

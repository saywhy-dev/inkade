import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";
import { resolveCachedChromiumExecutable } from "./helpers/chromium.ts";

const cachedExecutablePath = resolveCachedChromiumExecutable();
const isCi = Boolean(process.env.CI);
const defaultWorkers = isCi ? "2" : "4";
const parsedWorkers = Number.parseInt(process.env.INKADE_E2E_WORKERS ?? defaultWorkers, 10);
const E2E_WORKERS = Number.isFinite(parsedWorkers) && parsedWorkers >= 1 ? parsedWorkers : 4;

export default defineConfig({
  testDir: resolve(import.meta.dirname),
  globalSetup: resolve(import.meta.dirname, "global-setup.ts"),
  fullyParallel: true,
  workers: E2E_WORKERS,
  retries: isCi ? 1 : 0,
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  reporter: isCi
    ? [
        ["github"],
        ["html", { open: "never" }],
        ["junit", { outputFile: "test-results/e2e-junit.xml" }],
      ]
    : [["list"], ["html", { open: "never" }]],
  use: {
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    viewport: { width: 1360, height: 860 },
    trace: isCi ? "on-first-retry" : "retain-on-failure",
    video: "retain-on-failure",
    screenshot: "only-on-failure",
    ...(cachedExecutablePath
      ? { launchOptions: { executablePath: cachedExecutablePath } }
      : {}),
  },
  projects: [
    {
      name: "app",
      testMatch: /.*\.spec\.ts/,
      testIgnore: [/(?:^|\/)a11y-contrast-gates\.spec\.ts$/, /(?:^|\/)clipper-extension\.spec\.ts$/],
    },
    {
      name: "a11y",
      testMatch: /(?:^|\/)a11y-contrast-gates\.spec\.ts$/,
    },
    {
      name: "extension",
      testMatch: /(?:^|\/)clipper-extension\.spec\.ts$/,
    },
  ],
});

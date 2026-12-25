import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  countBpeTokens,
  getTokenCountingMode,
  resetTokenCountingForTests,
  setBpeCodecLoaderForTests,
  type BpeCodecApi,
} from "@inkade/core";
import {
  configureServerTokenCountingFromEnv,
  isCompiledBinaryRuntime,
  resolveTokenCountingModeFromEnv,
  TOKEN_COUNTING_MODE_ENV_KEY,
} from "./token-counting-config.ts";

afterEach(() => {
  resetTokenCountingForTests();
});

describe("server token counting env configuration", () => {
  test("resolveTokenCountingModeFromEnv defaults to estimate, normalizes values, and fails closed on invalid input", () => {
    expect(resolveTokenCountingModeFromEnv({})).toBe("estimate");
    expect(resolveTokenCountingModeFromEnv({ [TOKEN_COUNTING_MODE_ENV_KEY]: "" })).toBe("estimate");
    expect(resolveTokenCountingModeFromEnv({ [TOKEN_COUNTING_MODE_ENV_KEY]: "  " })).toBe("estimate");
    expect(resolveTokenCountingModeFromEnv({ [TOKEN_COUNTING_MODE_ENV_KEY]: "estimate" })).toBe("estimate");
    expect(resolveTokenCountingModeFromEnv({ [TOKEN_COUNTING_MODE_ENV_KEY]: " ESTIMATE " })).toBe("estimate");
    expect(resolveTokenCountingModeFromEnv({ [TOKEN_COUNTING_MODE_ENV_KEY]: "bpe" })).toBe("bpe");
    expect(resolveTokenCountingModeFromEnv({ [TOKEN_COUNTING_MODE_ENV_KEY]: "BPE" })).toBe("bpe");
    expect(() =>
      resolveTokenCountingModeFromEnv({ [TOKEN_COUNTING_MODE_ENV_KEY]: "exact" }),
    ).toThrow(/INKADE_TOKEN_COUNTING_MODE/);
  });

  test("configureServerTokenCountingFromEnv applies estimate/bpe and keeps bpe lazy (zero loader call at startup)", () => {
    resetTokenCountingForTests();
    expect(configureServerTokenCountingFromEnv({})).toBe("estimate");
    expect(getTokenCountingMode()).toBe("estimate");

    let loaderCalls = 0;
    const dummyCodec: BpeCodecApi = {
      countTokens: () => 7,
      encode: () => [1],
      decode: () => "",
    };
    setBpeCodecLoaderForTests(() => {
      loaderCalls += 1;
      return dummyCodec;
    });
    expect(
      configureServerTokenCountingFromEnv({ [TOKEN_COUNTING_MODE_ENV_KEY]: "bpe" }),
    ).toBe("bpe");
    expect(getTokenCountingMode()).toBe("bpe");
    expect(loaderCalls).toBe(0);

    expect(countBpeTokens("hello world")).toBe(7);
    expect(loaderCalls).toBe(1);
    expect(countBpeTokens("still cached")).toBe(7);
    expect(loaderCalls).toBe(1);
  });

  test("real runtime bpe config verifies resolvability without loading until the first count", () => {
    resetTokenCountingForTests();
    expect(
      configureServerTokenCountingFromEnv({ [TOKEN_COUNTING_MODE_ENV_KEY]: "bpe" }),
    ).toBe("bpe");
    expect(getTokenCountingMode()).toBe("bpe");
    expect(countBpeTokens("hello world")).toBe(2);
    expect(configureServerTokenCountingFromEnv({ [TOKEN_COUNTING_MODE_ENV_KEY]: "estimate" })).toBe(
      "estimate",
    );
  });

  test("compiled single-binary runtime ($bunfs) warns and falls back only when bpe is unresolvable", () => {
    expect(isCompiledBinaryRuntime("file:///$bunfs/root/apps/server/dist/index.js")).toBe(true);
    expect(isCompiledBinaryRuntime("file:///app/apps/server/dist/index.js")).toBe(false);
    expect(isCompiledBinaryRuntime("file:///B:/~BUN/root/index.js")).toBe(true);

    resetTokenCountingForTests();
    const warnings: { readonly obj: unknown; readonly msg: string | undefined }[] = [];
    const logger = {
      warn: (obj: unknown, msg?: string) => {
        warnings.push({ obj, msg });
      },
    };
    let verifyCalls = 0;
    const mode = configureServerTokenCountingFromEnv(
      { [TOKEN_COUNTING_MODE_ENV_KEY]: "bpe" },
      logger,
      {
        runtimeUrl: "file:///$bunfs/root/apps/server/dist/index.js",
        verifyResolvable: () => {
          verifyCalls += 1;
          return false;
        },
      },
    );
    expect(verifyCalls).toBe(1);
    expect(mode).toBe("estimate");
    expect(getTokenCountingMode()).toBe("estimate");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.msg).toContain("INKADE_TOKEN_COUNTING_MODE");
    expect(warnings[0]?.msg).toContain("bpe");
    expect(warnings[0]?.msg).toContain("estimate");

    resetTokenCountingForTests();
    warnings.length = 0;
    verifyCalls = 0;
    const resolvedMode = configureServerTokenCountingFromEnv(
      { [TOKEN_COUNTING_MODE_ENV_KEY]: "bpe" },
      logger,
      {
        runtimeUrl: "file:///$bunfs/root/apps/server/dist/index.js",
        verifyResolvable: () => {
          verifyCalls += 1;
          return true;
        },
      },
    );
    expect(verifyCalls).toBe(1);
    expect(resolvedMode).toBe("bpe");
    expect(getTokenCountingMode()).toBe("bpe");
    expect(warnings).toHaveLength(0);
  });

  test("regular runtime unresolvable bpe fails closed with clear diagnostics and preserves the active mode", () => {
    resetTokenCountingForTests();
    const logger = { warn: () => {} };
    expect(() =>
      configureServerTokenCountingFromEnv(
        { [TOKEN_COUNTING_MODE_ENV_KEY]: "bpe" },
        logger,
        { verifyResolvable: () => false },
      ),
    ).toThrow(/INKADE_TOKEN_COUNTING_MODE="bpe"[\s\S]*gpt-tokenizer\/encoding\/cl100k_base/);
    expect(getTokenCountingMode()).toBe("estimate");

    // Invalid env values remain fail-closed even in compiled binaries.
    expect(() =>
      configureServerTokenCountingFromEnv(
        { [TOKEN_COUNTING_MODE_ENV_KEY]: "bogus" },
        logger,
        { runtimeUrl: "file:///$bunfs/root/index.js" },
      ),
    ).toThrow(/Invalid INKADE_TOKEN_COUNTING_MODE/);
    expect(getTokenCountingMode()).toBe("estimate");
  });

  test("startup config failure consumes instance.ready rejection in standard and sidecar modes", async () => {
    const repoRoot = resolve(import.meta.dir, "../../../..");
    const run = async (extraEnv: Record<string, string>) => {
      const dataDir = mkdtempSync(join(tmpdir(), "inkade-token-startup-"));
      try {
        mkdirSync(join(dataDir, "sync-blobs"), { recursive: true });
        writeFileSync(join(dataDir, "sync-blobs/legacy.bin"), "legacy", "utf8");
        const stderrPath = join(dataDir, "stderr.log");
        const proc = Bun.spawn([process.execPath, "apps/server/src/index.ts"], {
          cwd: repoRoot,
          env: {
            ...process.env,
            INKADE_DATA_DIR: dataDir,
            INKADE_DB_PATH: join(dataDir, "inkade.db"),
            INKADE_TOKEN_COUNTING_MODE: "bogus",
            INKADE_SIDECAR_MODE: "false",
            PORT: "0",
            ...extraEnv,
          },
          stdout: "ignore",
          // Redirect child stderr to a temp file inside `dataDir` instead of a pipe:
          // in Bun 1.3.14 on macOS, sharing a test shard with jsdom tests can cause
          // child pipe reads to observe 0 bytes while direct fd file redirect stays lossless.
          stderr: Bun.file(stderrPath),
        });
        const timeout = Bun.sleep(10_000).then(() => {
          proc.kill();
          return -1;
        });
        const exitCode = await Promise.race([proc.exited, timeout]);
        const stderr = await Bun.file(stderrPath).text();
        return { exitCode, stderr };
      } finally {
        rmSync(dataDir, { recursive: true, force: true });
      }
    };

    const standard = await run({});
    expect(standard.exitCode).toBe(1);
    expect(standard.stderr).toContain("Invalid INKADE_TOKEN_COUNTING_MODE");
    expect(standard.stderr).not.toMatch(/unhandledRejection|UnhandledPromiseRejection/i);

    const sidecar = await run({
      INKADE_SIDECAR_MODE: "true",
      INKADE_SIDECAR_SECRET: "test-sidecar-secret",
    });
    expect(sidecar.exitCode).toBe(1);
    expect(sidecar.stderr).toContain("Invalid INKADE_TOKEN_COUNTING_MODE");
    expect(sidecar.stderr).not.toMatch(/unhandledRejection|UnhandledPromiseRejection/i);
  });
});

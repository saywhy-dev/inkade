import { afterEach, describe, expect, test } from "bun:test";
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

  test("compiled single-binary runtime ($bunfs) warns clearly and safely falls back to estimate", () => {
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
    const mode = configureServerTokenCountingFromEnv(
      { [TOKEN_COUNTING_MODE_ENV_KEY]: "bpe" },
      logger,
      { runtimeUrl: "file:///$bunfs/root/apps/server/dist/index.js" },
    );
    expect(mode).toBe("estimate");
    expect(getTokenCountingMode()).toBe("estimate");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.msg).toContain("INKADE_TOKEN_COUNTING_MODE");
    expect(warnings[0]?.msg).toContain("bpe");
    expect(warnings[0]?.msg).toContain("estimate");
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
});

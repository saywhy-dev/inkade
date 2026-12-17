import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  InkadeApiError,
  isInkadeApiError,
  isLikelyNetworkError,
  isRetryableOfflineStatus,
} from "./errors.ts";

describe("packages/sdk errors", () => {
  test("InkadeApiError captures status, code, message, and details and narrows via isInkadeApiError", () => {
    const err = new InkadeApiError(409, "VERSION_CONFLICT", "Version mismatch", {
      expectedVersion: 3,
    });
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("InkadeApiError");
    expect(err.status).toBe(409);
    expect(err.code).toBe("VERSION_CONFLICT");
    expect(err.message).toBe("Version mismatch");
    expect(err.details).toEqual({ expectedVersion: 3 });

    expect(isInkadeApiError(err)).toBe(true);
    expect(isInkadeApiError(new Error("plain"))).toBe(false);
    expect(isInkadeApiError({ status: 500, code: "HTTP_ERROR" })).toBe(false);
    expect(isInkadeApiError(null)).toBe(false);
  });

  test("isLikelyNetworkError classifies navigator.onLine=false, InkadeApiError status, TypeError, and connection messages", () => {
    const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    try {
      Object.defineProperty(globalThis, "navigator", {
        value: { onLine: true },
        configurable: true,
      });

      expect(isLikelyNetworkError(new InkadeApiError(0, "NETWORK", "Disconnected"))).toBe(true);
      expect(isLikelyNetworkError(new InkadeApiError(502, "BAD_GATEWAY", "Bad gateway"))).toBe(true);
      expect(isLikelyNetworkError(new InkadeApiError(503, "UNAVAILABLE", "Service down"))).toBe(true);
      expect(isLikelyNetworkError(new InkadeApiError(501, "NOT_IMPL", "Not implemented"))).toBe(false);
      expect(isLikelyNetworkError(new InkadeApiError(500, "INTERNAL", "Server bug"))).toBe(false);
      expect(isLikelyNetworkError(new InkadeApiError(400, "BAD_REQUEST", "Invalid"))).toBe(false);

      expect(isLikelyNetworkError(new TypeError("Failed to fetch"))).toBe(true);
      expect(isLikelyNetworkError(new Error("ECONNREFUSED 127.0.0.1"))).toBe(true);
      expect(isLikelyNetworkError(new Error("NetworkError when attempting to fetch"))).toBe(true);
      expect(isLikelyNetworkError(new Error("Request timeout"))).toBe(true);
      expect(isLikelyNetworkError("fetch failed")).toBe(true);
      expect(isLikelyNetworkError(new Error("Validation failed"))).toBe(false);
      expect(isLikelyNetworkError("Permission denied")).toBe(false);

      Object.defineProperty(globalThis, "navigator", {
        value: { onLine: false },
        configurable: true,
      });
      expect(isLikelyNetworkError(new Error("Validation failed"))).toBe(true);
    } finally {
      if (prevNav) {
        Object.defineProperty(globalThis, "navigator", prevNav);
      } else {
        Reflect.deleteProperty(globalThis, "navigator");
      }
    }
  });

  test("isRetryableOfflineStatus classifies 0, 401, 408, 429, and >= 500 as retryable and rejects permanent 4xx/2xx", () => {
    for (const retryableStatus of [0, 401, 408, 429, 500, 502, 503, 504]) {
      expect(isRetryableOfflineStatus(retryableStatus)).toBe(true);
    }
    for (const nonRetryableStatus of [-1, 200, 201, 204, 304, 400, 402, 403, 404, 407, 409, 413, 422, 430, 499]) {
      expect(isRetryableOfflineStatus(nonRetryableStatus)).toBe(false);
    }
    expect(isRetryableOfflineStatus(Number.NaN)).toBe(false);
  });

  test("root @inkade/sdk entrypoint stays isolated from heavy CRDT, schema-compilation, and DOM globals", async () => {
    const built = await Bun.build({
      entrypoints: [new URL("./index.ts", import.meta.url).pathname],
      target: "bun",
      external: ["@inkade/core", "@inkade/sync-engine"],
    });
    expect(built.success).toBe(true);
    const bundledCode = await built.outputs[0]?.text();
    expect(bundledCode).toBeDefined();
    for (const forbiddenSymbol of [
      "y-indexeddb",
      "IndexeddbPersistence",
      "encodeStateVector",
      "document.createElement",
      "window.postMessage",
      "indexedDB",
      "toJSONSchema",
    ]) {
      expect(bundledCode).not.toContain(forbiddenSymbol);
    }
  });

  test("client and http-transport bundles stay free of zod runtime without @inkade/core external", () => {
    const entrypoints = ["./client.ts", "./http-transport.ts"].map((entrypoint) =>
      fileURLToPath(new URL(entrypoint, import.meta.url)),
    );
    const forbiddenSymbols = ["_zod", "$Zod", "zod/v4", "ZodError", "toJSONSchema"] as const;
    const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
    // Bun 1.3's in-test module resolver ignores isolated package node_modules for nested
    // `Bun.build` calls; invoke `bun build` in a clean child process and inspect the emitted file.
    const outDir = mkdtempSync(join(tmpdir(), "inkade-sdk-zod-probe-"));
    try {
      for (const [index, entrypoint] of entrypoints.entries()) {
        const outFile = join(outDir, `bundle-${index}.js`);
        const proc = spawnSync(
          process.execPath,
          ["build", entrypoint, "--target=bun", `--outfile=${outFile}`],
          {
            cwd: repoRoot,
            encoding: "utf8",
            timeout: 60_000,
          },
        );
        if (proc.status !== 0) {
          throw new Error(
            `bun build probe failed for ${entrypoint} (status=${String(proc.status)}): ${proc.stderr}`,
          );
        }
        const bundledCode = readFileSync(outFile, "utf8");
        expect(bundledCode.length).toBeGreaterThan(100);
        const found = forbiddenSymbols.filter((marker) => bundledCode.includes(marker));
        expect(found).toEqual([]);
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});

import { describe, expect, test } from "bun:test";
import {
  buildBetterAuthTrustedOrigins,
  buildCorsOriginAllowlist,
} from "./origin-policy.ts";

function withCleanOriginEnv(run: () => void): void {
  const keys = ["INKADE_BASE_URL", "INKADE_APP_ORIGIN", "INKADE_CORS_ORIGINS", "INKADE_TRUSTED_ORIGINS"] as const;
  const saved = keys.map((key) => process.env[key]);
  try {
    for (const key of keys) delete process.env[key];
    run();
  } finally {
    keys.forEach((key, index) => {
      const value = saved[index];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
  }
}

describe("auth/cors trusted origin parity", () => {
  test("remote production origins drop default loopback trust in both builders", () => {
    withCleanOriginEnv(() => {
      const options = {
        baseURL: "https://notes.example.com/app",
        appOrigin: "https://app.example.com",
      };
      const cors = buildCorsOriginAllowlist(options);
      const auth = buildBetterAuthTrustedOrigins(options);
      for (const allowlist of [cors, auth]) {
        expect(allowlist).toContain("https://notes.example.com");
        expect(allowlist).toContain("https://app.example.com");
        expect(allowlist).toContain("tauri://localhost");
        expect(allowlist).toContain("https://appassets.androidplatform.net");
        expect(allowlist).not.toContain("http://localhost:*");
        expect(allowlist).not.toContain("https://127.0.0.1:*");
      }
    });
  });

  test("loopback deployments and explicit overrides keep loopback trust in both builders", () => {
    withCleanOriginEnv(() => {
      const loopback = { appOrigin: "http://localhost:3456" };
      for (const allowlist of [
        buildCorsOriginAllowlist(loopback),
        buildBetterAuthTrustedOrigins(loopback),
      ]) {
        expect(allowlist).toContain("http://localhost:*");
      }
      const forced = {
        baseURL: "https://notes.example.com",
        allowLoopbackOrigins: true,
      };
      for (const allowlist of [
        buildCorsOriginAllowlist(forced),
        buildBetterAuthTrustedOrigins(forced),
      ]) {
        expect(allowlist).toContain("http://localhost:*");
        expect(allowlist).toContain("https://notes.example.com");
      }
    });
  });
});

import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyAuthSecret, generateAuthSecret, initEnvFile } from "./init-env.ts";

describe("init:env first-run helper (P0-09)", () => {
  test("generates a 64-char hex secret and replaces the .env.example placeholder", () => {
    const secret = generateAuthSecret();
    expect(secret).toMatch(/^[0-9a-f]{64}$/);

    const root = mkdtempSync(join(tmpdir(), "inkade-init-env-"));
    try {
      writeFileSync(
        join(root, ".env.example"),
        "PORT=3456\nINKADE_AUTH_SECRET=replace-with-a-random-32-char-secret\nINKADE_BASE_URL=http://localhost:3456\n",
      );
      const first = initEnvFile(root);
      expect(first.created).toBe(true);
      expect(first.rotatedSecret).toBe(true);
      const env = readFileSync(join(root, ".env"), "utf8");
      const match = /^INKADE_AUTH_SECRET=([0-9a-f]{64})$/m.exec(env);
      expect(match).not.toBeNull();
      expect(env).toContain("INKADE_BASE_URL=http://localhost:3456");
      expect(env).not.toContain("replace-with-a-random-32-char-secret");
      if (process.platform !== "win32") {
        expect(statSync(join(root, ".env")).mode & 0o777).toBe(0o600);
      }

      // Idempotent: a real secret is never rotated by repeated runs.
      const second = initEnvFile(root);
      expect(second.created).toBe(false);
      expect(second.rotatedSecret).toBe(false);
      expect(readFileSync(join(root, ".env"), "utf8")).toBe(env);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("rotates an empty or placeholder secret in an existing .env", () => {
    const replaced = applyAuthSecret("INKADE_AUTH_SECRET=\n", "a".repeat(64));
    expect(replaced.rotatedSecret).toBe(true);
    expect(replaced.text).toBe(`INKADE_AUTH_SECRET=${"a".repeat(64)}\n`);

    const appended = applyAuthSecret("PORT=3456\n", "b".repeat(64));
    expect(appended.text).toBe(`PORT=3456\nINKADE_AUTH_SECRET=${"b".repeat(64)}\n`);
  });
});

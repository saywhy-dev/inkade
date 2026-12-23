import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveOrCreateServerInstanceId } from "./server-instance-id.ts";

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

describe("server instance id persistence", () => {
  test("creates and reuses the persisted id without Math.random entropy", () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-instance-id-"));
    dirs.push(dir);
    const originalRandom = Math.random;
    Math.random = () => {
      throw new Error("Math.random must not be used for instance id persistence");
    };
    try {
      const first = resolveOrCreateServerInstanceId(dir);
      const second = resolveOrCreateServerInstanceId(dir);
      expect(first).toMatch(/^srv_[0-9A-Za-z_-]{10,128}$/);
      expect(second).toBe(first);
    } finally {
      Math.random = originalRandom;
    }
  });
});

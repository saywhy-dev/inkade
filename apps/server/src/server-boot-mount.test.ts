import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SYNC_WIRE_PROTOCOL_VERSION } from "@inkade/core";
import { createSqliteDatabase } from "@inkade/db";
import { createInkadeApp } from "./app.ts";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

describe("server boot route mounting", () => {
  test("createInkadeApp on in-memory SQLite mounts health, REST collections, sync pull and /mcp", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "inkade-boot-mount-"));
    const dbBundle = createSqliteDatabase(":memory:");
    const instance = createInkadeApp({
      dbBundle,
      dataDir,
      localAutoAuth: true,
      authSecret: "test-secret-key-for-inkade-test-suite-32bytes",
      seedMode: "structure_only",
    });
    cleanups.push(() => {
      instance.close();
      dbBundle.sqlite.close();
      rmSync(dataDir, { recursive: true, force: true });
    });
    await instance.ready;

    const probes: readonly { readonly method: string; readonly path: string; readonly body?: string }[] = [
      { method: "GET", path: "/api/v1/health" },
      { method: "GET", path: "/api/v1/documents" },
      { method: "GET", path: "/api/v1/tasks" },
      { method: "GET", path: "/api/v1/projects" },
      { method: "GET", path: "/api/v1/tags" },
      {
        method: "POST",
        path: "/api/v1/sync/pull",
        body: JSON.stringify({
          clientId: "cli_boot_probe",
          minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mode: "bootstrap_full",
          lastSeq: 0,
          maxBytes: 524288,
        }),
      },
      { method: "GET", path: "/mcp" },
    ];
    for (const probe of probes) {
      const response = await instance.app.request(`http://inkade.test${probe.path}`, {
        method: probe.method,
        headers: probe.body ? { "Content-Type": "application/json" } : {},
        body: probe.body ?? null,
      });
      await response.arrayBuffer();
      expect(response.status, `${probe.method} ${probe.path} must be mounted, got ${response.status}`).not.toBe(404);
    }
  });
});

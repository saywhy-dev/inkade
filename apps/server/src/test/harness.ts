import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInkadeApp, type InkadeAppInstance } from "../app.ts";
import type { CreateInkadeAppOptions } from "../types.ts";

export interface TestServerHarness {
  readonly baseUrl: string;
  readonly dbPath: string;
  readonly dataDir: string;
  readonly tempDir: string;
  readonly instance: InkadeAppInstance;
  readonly server: ReturnType<typeof Bun.serve>;
  cleanup(): Promise<void>;
}

export interface StartTestServerOptions
  extends Omit<CreateInkadeAppOptions, "dbPath" | "dataDir"> {
  readonly prefix?: string | undefined;
  readonly dbPath?: string | undefined;
  readonly dataDir?: string | undefined;
}

const activeHarnesses = new Set<TestServerHarness>();

export async function startTestServer(
  options: StartTestServerOptions = {},
): Promise<TestServerHarness> {
  const { prefix = "inkade-server-test-", dbPath: customDbPath, dataDir: customDataDir, ...appOptions } = options;
  const tempDir = mkdtempSync(join(tmpdir(), prefix));
  const dbPath = customDbPath ?? join(tempDir, "inkade.db");
  const dataDir = customDataDir ?? tempDir;

  const instance = createInkadeApp({
    ...appOptions,
    dbPath,
    dataDir,
    localAutoAuth: appOptions.localAutoAuth ?? true,
    authSecret: appOptions.authSecret ?? "test-secret-key-for-inkade-test-suite-32bytes",
  });
  await instance.ready;

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, bunServer) => instance.fetch(req, bunServer),
    websocket: instance.websocket,
    idleTimeout: 30,
  });

  let cleaned = false;
  const harness: TestServerHarness = {
    baseUrl: `http://127.0.0.1:${server.port}`,
    dbPath,
    dataDir,
    tempDir,
    instance,
    server,
    async cleanup(): Promise<void> {
      if (cleaned) return;
      cleaned = true;
      activeHarnesses.delete(harness);
      await server.stop(true);
      instance.close();
      rmSync(tempDir, { recursive: true, force: true });
    },
  };

  activeHarnesses.add(harness);
  return harness;
}

export async function cleanupAllTestServers(): Promise<void> {
  const current = [...activeHarnesses].reverse();
  for (const harness of current) {
    await harness.cleanup();
  }
}

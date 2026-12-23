import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { asUserId, asWorkspaceId } from "@inkade/core";
import {
  createInkadeDbKernel,
  createSqliteDatabase,
  DEFAULT_WORKSPACE_ID,
  seedDefaultWorkspace,
  type SqliteDatabaseBundle,
} from "@inkade/db";
import { SseHub } from "../realtime/sse-hub.ts";
import { createTestApp, registerAutoCleanup } from "../test/harness.ts";
import { WakeService } from "./wake-service.ts";

registerAutoCleanup();

const bundles: SqliteDatabaseBundle[] = [];
const wakeServices: WakeService[] = [];

afterEach(() => {
  while (wakeServices.length > 0) {
    wakeServices.pop()?.dispose();
  }
  while (bundles.length > 0) {
    bundles.pop()?.sqlite.close();
  }
});

async function createWakeFixture() {
  const bundle = createSqliteDatabase(":memory:");
  bundles.push(bundle);
  const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
  await seedDefaultWorkspace(kernel);
  const sseHub = new SseHub({ spaces: kernel });
  const wake = new WakeService(kernel, sseHub);
  wakeServices.push(wake);
  return { kernel, wake };
}

describe("WakeService multi-workspace background sweep", () => {
  test("dynamically sweeps newly created non-default workspaces without prior wake activity", async () => {
    const { kernel, wake } = await createWakeFixture();
    let extraWorkspaceId: ReturnType<typeof asWorkspaceId> | null = null;
    wake.startBackgroundSweep({
      intervalMs: 60_000,
      workspaceIds: () => kernel.workspaceAuth.listWorkspaceIds(),
    });

    const first = await wake.runMaintenanceSweep();
    expect(first.sweptWorkspaces).toBe(1);

    const extra = await kernel.workspaceAuth.createWorkspace({
      slug: "wake-dynamic-ws",
      name: "Wake Dynamic WS",
      ownerUserId: asUserId("usr_wake_dynamic_owner"),
    });
    extraWorkspaceId = extra.id;
    const second = await wake.runMaintenanceSweep();
    expect(second.sweptWorkspaces).toBe(2);
    expect(extraWorkspaceId).toBe(extra.id);
    wake.stopBackgroundSweep();
  });

  test("concurrent runMaintenanceSweep calls share one single-flight execution while async provider is pending", async () => {
    const { wake } = await createWakeFixture();
    let releaseProvider: (() => void) | undefined;
    const providerGate = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    let providerCalls = 0;

    wake.startBackgroundSweep({
      intervalMs: 60_000,
      workspaceIds: async () => {
        providerCalls += 1;
        await providerGate;
        return [DEFAULT_WORKSPACE_ID];
      },
    });

    const p1 = wake.runMaintenanceSweep();
    const p2 = wake.runMaintenanceSweep();
    expect(p1).toBe(p2);
    expect(providerCalls).toBe(1);

    releaseProvider?.();
    const result = await p1;
    expect(result.sweptWorkspaces).toBe(1);
    wake.stopBackgroundSweep();
  });

  test("AbortSignal and stopBackgroundSweep cancel an in-flight sweep before executing DB maintenance", async () => {
    const { kernel, wake } = await createWakeFixture();
    const controller = new AbortController();
    let releaseProvider: (() => void) | undefined;
    const providerGate = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    const skipSpy = spyOn(kernel.object, "skipPendingWakeEventsOnTrashedEntities");

    wake.startBackgroundSweep({
      intervalMs: 60_000,
      signal: controller.signal,
      workspaceIds: async () => {
        await providerGate;
        return [DEFAULT_WORKSPACE_ID];
      },
    });

    const pendingSweep = wake.runMaintenanceSweep();
    controller.abort();
    releaseProvider?.();
    const aborted = await pendingSweep;
    expect(aborted.sweptWorkspaces).toBe(0);
    expect(skipSpy).toHaveBeenCalledTimes(0);

    // Pre-aborted signal must refuse to arm a new sweep timer/provider.
    let calledAfterAbort = 0;
    wake.startBackgroundSweep({
      intervalMs: 60_000,
      signal: controller.signal,
      workspaceIds: () => {
        calledAfterAbort += 1;
        return [DEFAULT_WORKSPACE_ID];
      },
    });
    await wake.runMaintenanceSweep();
    expect(calledAfterAbort).toBe(0);
    skipSpy.mockRestore();
  });

  test("app wiring discovers runtime-created non-default workspaces", async () => {
    const harness = await createTestApp({
      prefix: "inkade-wake-multiws-app-",
      inMemory: true,
    });
    await harness.instance.kernel.workspaceAuth.createWorkspace({
      slug: "extra-wake-ws",
      name: "Extra Wake WS",
      ownerUserId: asUserId("usr_extra_wake_owner"),
    });
    const result = await harness.instance.services.wake.runMaintenanceSweep();
    expect(result.sweptWorkspaces).toBeGreaterThanOrEqual(2);
  });
});

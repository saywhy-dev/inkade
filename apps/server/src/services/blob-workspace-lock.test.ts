import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  quarantineAndUnlinkBlob,
  withWorkspaceBlobLock,
} from "./blob-workspace-lock.ts";

const tempDirs: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "inkade-blob-lock-"));
  tempDirs.push(root);
  return root;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("workspace blob lock", () => {
  test("serializes a queued task and never releases the live successor entry", async () => {
    let active = 0;
    let maxActive = 0;
    let signalA!: () => void;
    let signalB!: () => void;
    let signalC!: () => void;
    const startedA = new Promise<void>((resolve) => {
      signalA = resolve;
    });
    const startedB = new Promise<void>((resolve) => {
      signalB = resolve;
    });
    const startedC = new Promise<void>((resolve) => {
      signalC = resolve;
    });
    let releaseA!: () => void;
    let releaseB!: () => void;
    let releaseC!: () => void;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const gateB = new Promise<void>((resolve) => {
      releaseB = resolve;
    });
    const gateC = new Promise<void>((resolve) => {
      releaseC = resolve;
    });
    const run = (
      signal: () => void,
      gate: Promise<void>,
    ): Promise<void> =>
      withWorkspaceBlobLock("ws_lock", async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        signal();
        try {
          await gate;
        } finally {
          active -= 1;
        }
      });

    const first = run(signalA, gateA);
    await startedA;
    const second = run(signalB, gateB);
    releaseA();
    await first;
    await startedB;
    const third = run(signalC, gateC);
    const thirdStartedEarly = await Promise.race([
      startedC.then(() => true),
      Bun.sleep(25).then(() => false),
    ]);
    expect(thirdStartedEarly).toBe(false);
    releaseB();
    await second;
    await startedC;
    releaseC();
    await third;
    expect(maxActive).toBe(1);
  });
});

describe("quarantineAndUnlinkBlob", () => {
  test("treats a missing source as already unlinked and removes existing files", async () => {
    const root = makeRoot();
    const missing = await quarantineAndUnlinkBlob(root, "ws/sha256/aa/missing.blob");
    expect(missing.unlinked).toBe(true);
    expect(missing.errorCode).toBeNull();

    const storageKey = "ws/sha256/bb/present.blob";
    const sourcePath = join(root, storageKey);
    mkdirSync(dirname(sourcePath), { recursive: true });
    writeFileSync(sourcePath, new Uint8Array([1, 2, 3]));
    const removed = await quarantineAndUnlinkBlob(root, storageKey);
    expect(removed.unlinked).toBe(true);
    expect(removed.errorCode).toBeNull();
    expect(removed.quarantinePath.length).toBeGreaterThan(0);
    expect(existsSync(sourcePath)).toBe(false);
  });
});

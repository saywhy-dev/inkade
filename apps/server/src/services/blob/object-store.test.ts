import { afterEach, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { link } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  BlobRangeError,
  createLocalBlobObjectStore,
  normalizeAndValidateStorageKey,
} from "./object-store.ts";
import {
  runBlobObjectStoreContractTests,
  runBlobObjectStoreLargeRangeTests,
} from "./object-store-contract.ts";

const tempRoots: string[] = [];

afterEach(() => {
  while (tempRoots.length > 0) {
    rmSync(tempRoots.pop()!, { recursive: true, force: true });
  }
});

runBlobObjectStoreContractTests("local", () => {
  const root = mkdtempSync(join(tmpdir(), "inkade-object-store-"));
  tempRoots.push(root);
  return {
    store: createLocalBlobObjectStore(root),
    rootPath: root,
    cleanup: () => {
      rmSync(root, { recursive: true, force: true });
    },
  };
});

runBlobObjectStoreLargeRangeTests("local", () => {
  const root = mkdtempSync(join(tmpdir(), "inkade-object-store-range-"));
  tempRoots.push(root);
  return {
    store: createLocalBlobObjectStore(root),
    cleanup: () => {
      rmSync(root, { recursive: true, force: true });
    },
  };
});

runBlobObjectStoreContractTests("local-no-rootPath-skips-symlink-guard", () => {
  const root = mkdtempSync(join(tmpdir(), "inkade-object-store-noroot-"));
  tempRoots.push(root);
  return {
    store: createLocalBlobObjectStore(root),
    cleanup: () => {
      rmSync(root, { recursive: true, force: true });
    },
  };
});

runBlobObjectStoreContractTests("non-local-with-impossible-rootPath-skips-symlink-guard", () => {
  const root = mkdtempSync(join(tmpdir(), "inkade-object-store-nonlocal-"));
  tempRoots.push(root);
  const local = createLocalBlobObjectStore(root);
  return {
    store: {
      driver: "s3",
      putIfAbsent: local.putIfAbsent.bind(local),
      getBytes: local.getBytes.bind(local),
      openReadStream: local.openReadStream.bind(local),
      head: local.head.bind(local),
      deleteObject: local.deleteObject.bind(local),
    },
    rootPath: "/dev/null/impossible-root",
    cleanup: () => {
      rmSync(root, { recursive: true, force: true });
    },
  };
});

describe("LocalBlobObjectStore boundary guards and putFileIfAbsent", () => {
  test("validates storage key character and workspace boundaries strictly", () => {
    const hash = "a".repeat(64);
    expect(normalizeAndValidateStorageKey(`ws_1/sha256/aa/${hash}`, "ws_1")).toBe(
      `ws_1/sha256/aa/${hash}`,
    );
    expect(normalizeAndValidateStorageKey(`ws_1/with space/${hash}`)).toBe(
      `ws_1/with space/${hash}`,
    );
    expect(normalizeAndValidateStorageKey(`ws_1/nbsp\u00a0ok/${hash}`)).toBe(
      `ws_1/nbsp\u00a0ok/${hash}`,
    );
    for (const bad of [
      `ws_1/ctrl\u001f/${hash}`,
      `ws_1/c1\u0080/${hash}`,
      `ws_1/c1\u009f/${hash}`,
      `ws_1/del\u007f/${hash}`,
      `ws_1/col:on/${hash}`,
      `ws_1/ls\u2028/${hash}`,
      `ws_1/ps\u2029/${hash}`,
      "a/./b",
      "a/../b",
      "",
    ]) {
      expect(() => normalizeAndValidateStorageKey(bad)).toThrow();
    }
    expect(() => normalizeAndValidateStorageKey(`ws_1/${hash}`, "ws_2")).toThrow();
  });

  test("putFileIfAbsent validates regular files, exact byte size, and EEXIST deduplication", async () => {
    const root = mkdtempSync(join(tmpdir(), "inkade-object-store-putfile-"));
    tempRoots.push(root);
    const store = createLocalBlobObjectStore(root);
    const dirPath = join(root, "subdir");
    mkdirSync(dirPath, { recursive: true });
    const srcPath = join(root, "source.bin");
    const payload = new Uint8Array(64 * 1024 + 17).fill(0x42);
    writeFileSync(srcPath, payload);
    const key = `ws_1/sha256/42/${"4".repeat(64)}`;

    const expectReject = async (work: Promise<unknown>, pattern: RegExp | (new (...args: never[]) => Error)): Promise<void> => {
      const err = await work.then(
        () => {
          throw new Error("Expected promise to reject");
        },
        (caught: unknown) => caught,
      );
      if (pattern instanceof RegExp) {
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toMatch(pattern);
      } else {
        expect(err).toBeInstanceOf(pattern);
      }
    };

    await expectReject(store.putFileIfAbsent!(key, dirPath, 0), /regular file/i);
    await expectReject(store.putFileIfAbsent!(key, srcPath, payload.byteLength - 1), /byte size mismatch/i);
    await expectReject(store.putFileIfAbsent!(key, srcPath, payload.byteLength + 1), /byte size mismatch/i);

    expect(await store.putFileIfAbsent!(key, srcPath, payload.byteLength)).toBe(true);
    expect(await store.putFileIfAbsent!(key, srcPath, payload.byteLength)).toBe(false);
    expect(await store.getBytes(key, payload.byteLength)).toEqual(payload);
    await expectReject(store.getBytes(key, payload.byteLength - 1), /exceeds max limit/i);

    const exact64k = new Uint8Array(64 * 1024).fill(0x33);
    const exactKey = `ws_1/sha256/33/${"3".repeat(64)}`;
    await store.putIfAbsent(exactKey, exact64k);
    expect(await store.getBytes(exactKey, exact64k.byteLength)).toEqual(exact64k);

    const oneByteKey = `ws_1/sha256/01/${"1".repeat(64)}`;
    await store.putIfAbsent(oneByteKey, new Uint8Array([99]));
    const single = await store.openReadStream(oneByteKey, { start: 0, end: 0 });
    expect(single).not.toBeNull();
    const reader = single!.stream.getReader();
    const chunk = await reader.read();
    expect(Array.from(chunk.value ?? [])).toEqual([99]);
    expect((await reader.read()).done).toBe(true);
    await expectReject(store.openReadStream(oneByteKey, { start: -1, end: 0 }), BlobRangeError);
    await expectReject(store.openReadStream(oneByteKey, { start: 1, end: 1 }), BlobRangeError);
    expect(await store.head(oneByteKey)).toEqual({ size: 1 });
  });

  test("putFileIfAbsent handles EXDEV/EPERM/ENOTSUP/EMLINK copy fallback, EEXIST cleanup, and size drift", async () => {
    const root = mkdtempSync(join(tmpdir(), "inkade-object-store-fallback-"));
    tempRoots.push(root);
    const makeErrno = (code: string): NodeJS.ErrnoException =>
      Object.assign(new Error(`simulated ${code}`), { code });
    const expectReject = async (work: Promise<unknown>, pattern: RegExp): Promise<void> => {
      const err = await work.then(
        () => {
          throw new Error("Expected promise to reject");
        },
        (caught: unknown) => caught,
      );
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toMatch(pattern);
    };

    const payload = new Uint8Array(70 * 1024).fill(0x55);
    const srcPath = join(root, "fallback-src.bin");
    writeFileSync(srcPath, payload);

    // Every fallback errno code copies >64 KiB across multiple chunks and cleans up .tmp-*
    for (const code of ["EXDEV", "EPERM", "ENOTSUP", "EMLINK"] as const) {
      let calls = 0;
      const store = createLocalBlobObjectStore(root, {
        linkFn: async (existingPath, newPath) => {
          calls += 1;
          if (calls === 1) throw makeErrno(code);
          await link(existingPath, newPath);
        },
      });
      const key = `ws_fb/sha256/55/${code.toLowerCase().padEnd(64, "a")}`;
      expect(await store.putFileIfAbsent!(key, srcPath, payload.byteLength)).toBe(true);
      expect(calls).toBe(2);
      expect(await store.getBytes(key, payload.byteLength)).toEqual(payload);
      expect(readdirSync(join(root, dirname(key))).filter((f) => f.includes(".tmp-"))).toEqual([]);
    }

    // Second link encountering EEXIST returns false and cleans up .tmp-*
    {
      let calls = 0;
      const key = `ws_fb/sha256/66/${"6".repeat(64)}`;
      const store = createLocalBlobObjectStore(root, {
        linkFn: () => {
          calls += 1;
          return Promise.reject(makeErrno(calls === 1 ? "EXDEV" : "EEXIST"));
        },
      });
      expect(await store.putFileIfAbsent!(key, srcPath, payload.byteLength)).toBe(false);
      expect(calls).toBe(2);
      expect(readdirSync(join(root, dirname(key))).filter((f) => f.includes(".tmp-"))).toEqual([]);
    }

    // Non-EEXIST error on second link propagates and still cleans up .tmp-*
    {
      let calls = 0;
      const key = `ws_fb/sha256/77/${"7".repeat(64)}`;
      const store = createLocalBlobObjectStore(root, {
        linkFn: () => {
          calls += 1;
          return Promise.reject(makeErrno(calls === 1 ? "EXDEV" : "EIO"));
        },
      });
      await expectReject(store.putFileIfAbsent!(key, srcPath, payload.byteLength), /simulated EIO/);
      expect(readdirSync(join(root, dirname(key))).filter((f) => f.includes(".tmp-"))).toEqual([]);
    }

    // Non-fallback error code on first link propagates immediately
    {
      const key = `ws_fb/sha256/88/${"8".repeat(64)}`;
      const store = createLocalBlobObjectStore(root, {
        linkFn: () => Promise.reject(makeErrno("EACCES")),
      });
      await expectReject(store.putFileIfAbsent!(key, srcPath, payload.byteLength), /simulated EACCES/);
    }

    // Source file growing mid-copy throws "Upload source grew past declared byte size"
    {
      const driftSrc = join(root, "grow.bin");
      writeFileSync(driftSrc, new Uint8Array(16).fill(1));
      const key = `ws_fb/sha256/99/${"9".repeat(64)}`;
      const store = createLocalBlobObjectStore(root, {
        linkFn: () => {
          appendFileSync(driftSrc, new Uint8Array([2]));
          return Promise.reject(makeErrno("EXDEV"));
        },
      });
      await expectReject(store.putFileIfAbsent!(key, driftSrc, 16), /grew past declared byte size/);
    }

    // Source file shrinking mid-copy throws "Upload source byte size mismatch"
    {
      const driftSrc = join(root, "shrink.bin");
      writeFileSync(driftSrc, new Uint8Array(16).fill(1));
      const key = `ws_fb/sha256/aa/${"a".repeat(64)}`;
      const store = createLocalBlobObjectStore(root, {
        linkFn: () => {
          truncateSync(driftSrc, 15);
          return Promise.reject(makeErrno("EXDEV"));
        },
      });
      await expectReject(store.putFileIfAbsent!(key, driftSrc, 16), /byte size mismatch/);
    }
  });
});

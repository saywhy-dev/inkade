import { afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalBlobObjectStore } from "./object-store.ts";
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

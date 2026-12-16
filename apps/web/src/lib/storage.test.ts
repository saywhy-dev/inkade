import { describe, expect, test } from "bun:test";
import {
  createSafeWebStorage,
  readStorageJson,
  readStorageRaw,
  readStorageString,
  removeStorageKey,
  writeStorageJson,
  writeStorageString,
} from "./storage.ts";

function makeMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key) {
      return store.get(key) ?? null;
    },
    key(index) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key) {
      store.delete(key);
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
  };
}

function makeThrowingStorage(): Storage {
  return {
    length: 0,
    clear() {
      throw new Error("SecurityError");
    },
    getItem() {
      throw new Error("SecurityError");
    },
    key() {
      return null;
    },
    removeItem() {
      throw new Error("SecurityError");
    },
    setItem() {
      throw new Error("QuotaExceededError");
    },
  };
}

describe("lib/storage safe web storage helpers", () => {
  test("reads, writes, trims, and removes string and JSON payloads safely", () => {
    const storage = makeMemoryStorage();

    expect(writeStorageString(storage, "token", "  abc_123  ")).toBe(true);
    expect(readStorageRaw(storage, "token")).toBe("  abc_123  ");
    expect(readStorageString(storage, "token")).toBe("abc_123");

    expect(writeStorageString(storage, "blank", "   ")).toBe(true);
    expect(readStorageString(storage, "blank")).toBeNull();

    expect(writeStorageJson(storage, "obj", { a: 1, b: "ok" })).toBe(true);
    expect(readStorageJson<{ readonly a: number; readonly b: string }>(storage, "obj")).toEqual({
      a: 1,
      b: "ok",
    });

    storage.setItem("bad-json", "{invalid");
    expect(readStorageJson(storage, "bad-json")).toBeNull();

    removeStorageKey(storage, "token");
    expect(readStorageRaw(storage, "token")).toBeNull();
  });

  test("createSafeWebStorage absorbs QuotaExceededError and SecurityError gracefully", () => {
    const throwing = makeThrowingStorage();
    const zustandStorage = createSafeWebStorage(() => throwing);

    expect(zustandStorage.getItem("k")).toBeNull();
    expect(() => zustandStorage.setItem("k", "val")).not.toThrow();
    expect(() => zustandStorage.removeItem("k")).not.toThrow();
    expect(writeStorageString(throwing, "k", "val")).toBe(false);
    expect(readStorageString(throwing, "k")).toBeNull();
    expect(readStorageRaw(throwing, "k")).toBeNull();
  });
});

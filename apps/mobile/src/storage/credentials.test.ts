import { describe, expect, test } from "bun:test";
import { normalizeServerBaseUrl } from "../lib/url.ts";
import {
  clearCredentials,
  loadCredentials,
  saveCredentials,
  SecureStorageUnavailableError,
  type SecureStoreLike,
} from "./credentials.ts";
import { MOBILE_KV_KEYS } from "./keys.ts";
import type { KvDriver } from "./kv.ts";

function createMemoryKv(): KvDriver & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItemSync(key) {
      return map.get(key) ?? null;
    },
    setItemSync(key, value) {
      map.set(key, value);
    },
    removeItemSync(key) {
      return map.delete(key);
    },
  };
}

function createMemorySecureStore(): SecureStoreLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItemAsync(key) {
      return Promise.resolve(map.get(key) ?? null);
    },
    setItemAsync(key, value) {
      map.set(key, value);
      return Promise.resolve();
    },
    deleteItemAsync(key) {
      map.delete(key);
      return Promise.resolve();
    },
  };
}

describe("@inkade/mobile credentials storage", () => {
  test("saves encrypted credentials to SecureStore and scrubs plaintext KV residue", async () => {
    const secureStore = createMemorySecureStore();
    const kv = createMemoryKv();
    // Pre-existing legacy plaintext credential left in KV
    kv.setItemSync(
      "inkade.mobile.credentials.v1",
      JSON.stringify({
        baseUrl: "http://old.local:3456",
        authMode: "token",
        token: "tok_legacy_plaintext",
      }),
    );

    await saveCredentials(
      {
        baseUrl: "https://inkade.example.com///",
        authMode: "token",
        token: "tok_encrypted_new",
      },
      { secureStore, kv },
    );

    // Plaintext KV residue must be removed once SecureStore succeeds
    expect(kv.map.size).toBe(0);
    expect(secureStore.map.size).toBe(1);

    const loaded = await loadCredentials({ secureStore, kv });
    expect(loaded).toEqual({
      baseUrl: "https://inkade.example.com",
      authMode: "token",
      token: "tok_encrypted_new",
    });
  });

  test("allows non-secret local-auto fallback to KV when SecureStore throws on write or read", async () => {
    const kv = createMemoryKv();
    const throwingSecureStore: SecureStoreLike = {
      getItemAsync: () => Promise.reject(new Error("Keychain locked")),
      setItemAsync: () => Promise.reject(new Error("Keychain unavailable")),
      deleteItemAsync: () => Promise.reject(new Error("Keychain delete failed")),
    };

    await saveCredentials(
      {
        baseUrl: "http://127.0.0.1:3456/",
        authMode: "local-auto",
      },
      { secureStore: throwingSecureStore, kv },
    );

    expect(kv.map.size).toBe(1);
    const loaded = await loadCredentials({ secureStore: throwingSecureStore, kv });
    expect(loaded).toEqual({
      baseUrl: "http://127.0.0.1:3456",
      authMode: "local-auto",
    });

    // Also works when SecureStore is null (unavailable platform)
    kv.map.clear();
    await saveCredentials(
      {
        baseUrl: "http://127.0.0.1:3456/",
        authMode: "local-auto",
      },
      { secureStore: null, kv },
    );
    expect(await loadCredentials({ secureStore: null, kv })).toEqual({
      baseUrl: "http://127.0.0.1:3456",
      authMode: "local-auto",
    });

    // clearCredentials wipes KV even when SecureStore.deleteItemAsync throws
    await clearCredentials({ secureStore: throwingSecureStore, kv });
    expect(kv.map.size).toBe(0);
    expect(await loadCredentials({ secureStore: null, kv })).toBeNull();
  });

  test("fails closed with SecureStorageUnavailableError and writes ZERO plaintext to KV when saving token without SecureStore", async () => {
    const kv = createMemoryKv();

    // 1. SecureStore is null
    const nullErr = await saveCredentials(
      {
        baseUrl: "https://inkade.example.com",
        authMode: "token",
        token: "tok_secret_never_kv",
      },
      { secureStore: null, kv },
    ).catch((err: unknown) => err);

    expect(nullErr).toBeInstanceOf(SecureStorageUnavailableError);
    expect((nullErr as SecureStorageUnavailableError).code).toBe("SECURE_STORAGE_UNAVAILABLE");
    expect(kv.map.size).toBe(0);
    expect(kv.getItemSync(MOBILE_KV_KEYS.credentials)).toBeNull();

    // 2. SecureStore.setItemAsync throws at runtime
    const throwingSecureStore: SecureStoreLike = {
      getItemAsync: () => Promise.resolve(null),
      setItemAsync: () => Promise.reject(new Error("Android Keystore locked")),
      deleteItemAsync: () => Promise.resolve(),
    };
    const throwErr = await saveCredentials(
      {
        baseUrl: "https://inkade.example.com",
        authMode: "token",
        token: "tok_secret_throw",
      },
      { secureStore: throwingSecureStore, kv },
    ).catch((err: unknown) => err);

    expect(throwErr).toBeInstanceOf(SecureStorageUnavailableError);
    expect(kv.map.size).toBe(0);

    // 3. Even authMode="local-auto" with a non-empty token refuses plaintext KV fallback
    const mixedErr = await saveCredentials(
      {
        baseUrl: "https://inkade.example.com",
        authMode: "local-auto",
        token: "tok_sneaky_secret",
      },
      { secureStore: null, kv },
    ).catch((err: unknown) => err);

    expect(mixedErr).toBeInstanceOf(SecureStorageUnavailableError);
    expect(kv.map.size).toBe(0);
  });

  test("loadCredentials migrates & scrubs legacy plaintext token when SecureStore is available, and scrubs & fails closed when unavailable", async () => {
    // Case A: SecureStore IS available -> migrate legacy KV token into SecureStore and scrub KV immediately
    const secureStore = createMemorySecureStore();
    const kvA = createMemoryKv();
    kvA.setItemSync(
      MOBILE_KV_KEYS.credentials,
      JSON.stringify({
        baseUrl: "https://legacy.inkade.app///",
        authMode: "token",
        token: "tok_legacy_migrate",
      }),
    );

    const migrated = await loadCredentials({ secureStore, kv: kvA });
    expect(migrated).toEqual({
      baseUrl: "https://legacy.inkade.app",
      authMode: "token",
      token: "tok_legacy_migrate",
    });
    expect(kvA.map.size).toBe(0);
    expect(secureStore.map.get(MOBILE_KV_KEYS.credentials)).toContain("tok_legacy_migrate");

    // Case B: SecureStore is null -> scrub legacy KV token immediately and return null (fail closed)
    const kvB = createMemoryKv();
    kvB.setItemSync(
      MOBILE_KV_KEYS.credentials,
      JSON.stringify({
        baseUrl: "https://legacy.inkade.app",
        authMode: "token",
        token: "tok_legacy_scrub",
      }),
    );

    expect(await loadCredentials({ secureStore: null, kv: kvB })).toBeNull();
    expect(kvB.map.size).toBe(0);

    // Case C: SecureStore throws on write during migration -> scrub legacy KV token and fail closed
    const kvC = createMemoryKv();
    kvC.setItemSync(
      MOBILE_KV_KEYS.credentials,
      JSON.stringify({
        baseUrl: "https://legacy.inkade.app",
        authMode: "token",
        token: "tok_legacy_write_fail",
      }),
    );
    const brokenWriteStore: SecureStoreLike = {
      getItemAsync: () => Promise.resolve(null),
      setItemAsync: () => Promise.reject(new Error("Keychain full")),
      deleteItemAsync: () => Promise.resolve(),
    };

    expect(await loadCredentials({ secureStore: brokenWriteStore, kv: kvC })).toBeNull();
    expect(kvC.map.size).toBe(0);
  });

  test("rejects malformed JSON, non-http(s) URLs, and unknown authMode payloads", async () => {
    const kv = createMemoryKv();
    const invalidPayloads = [
      "{not-valid-json",
      "null",
      JSON.stringify({ baseUrl: "javascript:alert(1)", authMode: "token", token: "t" }),
      JSON.stringify({ baseUrl: "file:///etc/passwd", authMode: "token", token: "t" }),
      JSON.stringify({ baseUrl: "https://inkade.app", authMode: "oauth" }),
      JSON.stringify({ authMode: "token" }),
    ];

    for (const raw of invalidPayloads) {
      kv.setItemSync("inkade.mobile.credentials.v1", raw);
      expect(await loadCredentials({ secureStore: null, kv })).toBeNull();
    }

    expect(normalizeServerBaseUrl("https://inkade.app/sub///")).toBe("https://inkade.app/sub");
    expect(normalizeServerBaseUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeServerBaseUrl("   ")).toBeNull();
  });

  test("clearCredentials wipes both SecureStore and KV atomically", async () => {
    const secureStore = createMemorySecureStore();
    const kv = createMemoryKv();
    const raw = JSON.stringify({
      baseUrl: "https://inkade.app",
      authMode: "token",
      token: "tok_both",
    });
    await secureStore.setItemAsync("inkade.mobile.credentials.v1", raw);
    kv.setItemSync("inkade.mobile.credentials.v1", raw);

    await clearCredentials({ secureStore, kv });
    expect(secureStore.map.size).toBe(0);
    expect(kv.map.size).toBe(0);
    expect(await loadCredentials({ secureStore, kv })).toBeNull();
  });

  test("allows empty-string token on local-auto without SecureStore and supports default adapters", async () => {
    const kv = createMemoryKv();
    await saveCredentials(
      {
        baseUrl: "http://127.0.0.1:3456",
        authMode: "local-auto",
        token: "",
      },
      { secureStore: null, kv },
    );
    expect(kv.map.size).toBe(1);
    expect(await loadCredentials({ secureStore: null, kv })).toEqual({
      baseUrl: "http://127.0.0.1:3456",
      authMode: "local-auto",
    });

    await clearCredentials();
    try {
      await saveCredentials({
        baseUrl: "http://127.0.0.1:3456/",
        authMode: "local-auto",
      });
      expect(await loadCredentials()).toEqual({
        baseUrl: "http://127.0.0.1:3456",
        authMode: "local-auto",
      });
    } finally {
      await clearCredentials();
    }
    expect(await loadCredentials()).toBeNull();
  });

  test("fails closed and scrubs legacy KV token without migrating when SecureStore read throws", async () => {
    const kv = createMemoryKv();
    kv.setItemSync(
      MOBILE_KV_KEYS.credentials,
      JSON.stringify({
        baseUrl: "https://legacy.inkade.app",
        authMode: "token",
        token: "tok_legacy_read_locked",
      }),
    );

    let setCalls = 0;
    const readFailingStore: SecureStoreLike = {
      getItemAsync: () => Promise.reject(new Error("Keychain read locked")),
      setItemAsync: () => {
        setCalls += 1;
        return Promise.resolve();
      },
      deleteItemAsync: () => Promise.resolve(),
    };

    expect(await loadCredentials({ secureStore: readFailingStore, kv })).toBeNull();
    expect(setCalls).toBe(0);
    expect(kv.map.size).toBe(0);
  });
});

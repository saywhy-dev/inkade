import { describe, expect, test } from "bun:test";
import { normalizeServerBaseUrl } from "../lib/url.ts";
import {
  clearCredentials,
  loadCredentials,
  saveCredentials,
  type SecureStoreLike,
} from "./credentials.ts";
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

  test("falls back cleanly to KV when SecureStore throws on write or read", async () => {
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

    // clearCredentials wipes KV even when SecureStore.deleteItemAsync throws
    await clearCredentials({ secureStore: throwingSecureStore, kv });
    expect(kv.map.size).toBe(0);
    expect(await loadCredentials({ secureStore: null, kv })).toBeNull();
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
});

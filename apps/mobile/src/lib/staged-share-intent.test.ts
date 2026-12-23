import { beforeEach, describe, expect, test } from "bun:test";
import type { InkadeOfflineShellNativeModule } from "../../modules/inkade-offline-shell/index.ts";
import {
  consumeStagedShareIntentOnce,
  isShareHandleConsumed,
  isValidShareHandle,
  MAX_STAGED_SHARE_TEXT_CHARS,
  parseStagedSharePayload,
  purgeStagedShareIntentsOnSessionChange,
  readStagedShareIntentForHandle,
  SHARE_STAGING_TTL_MS,
  truncateUtf16Safe,
} from "./staged-share-intent.ts";

function createMockNativeStaging() {
  const store = new Map<string, string>();
  const mock: InkadeOfflineShellNativeModule = {
    hasBundledWebDist: () => Promise.resolve(false),
    configure: () => Promise.resolve(),
    readStagedShareIntent: (handle) => {
      const raw = store.get(handle);
      if (!raw) return Promise.resolve(null);
      const parsed = JSON.parse(raw) as { consumed?: boolean };
      return Promise.resolve(parsed.consumed ? null : raw);
    },
    consumeStagedShareIntent: (handle) => {
      const raw = store.get(handle);
      if (!raw) return Promise.resolve(false);
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed.consumed === true) return Promise.resolve(false);
      parsed.consumed = true;
      store.set(handle, JSON.stringify(parsed));
      return Promise.resolve(true);
    },
    purgeStagedShareIntents: () => {
      const count = store.size;
      store.clear();
      return Promise.resolve(count);
    },
  };
  return { store, mock };
}

describe("staged-share-intent (K11 / R7)", () => {
  beforeEach(async () => {
    await purgeStagedShareIntentsOnSessionChange(null);
  });

  test("rejects path traversal and malformed share handles", async () => {
    const { mock } = createMockNativeStaging();
    const badHandles = ["", "short", "../secret", "shr/../../etc/passwd", "shr\\win", "shr_bad\0id"];
    for (const bad of badHandles) {
      expect(isValidShareHandle(bad)).toBe(false);
      expect(await readStagedShareIntentForHandle(bad, { nativeModuleOverride: mock })).toEqual({
        status: "invalid",
      });
      expect(await consumeStagedShareIntentOnce(bad, { nativeModuleOverride: mock })).toBe(false);
    }
  });

  test("reads without deleting, then consumes atomically only once across repeated cold/warm calls", async () => {
    const { store, mock } = createMockNativeStaging();
    const handle = "shr_abcdef0123456789abcdef0123456789";
    const now = 1_700_000_000_000;
    store.set(
      handle,
      JSON.stringify({
        handle,
        text: "Long shared note without URL query truncation",
        title: "Shared Title",
        url: "https://inkade.app/article",
        createdAt: now,
        consumed: false,
        attachment: {
          uri: "content://media/external/images/42",
          mimeType: "image/png",
          name: "diagram.png",
        },
      }),
    );

    // Reading twice returns ready both times without deleting or consuming.
    const firstRead = await readStagedShareIntentForHandle(handle, {
      now,
      nativeModuleOverride: mock,
    });
    const secondRead = await readStagedShareIntentForHandle(handle, {
      now,
      nativeModuleOverride: mock,
    });
    expect(firstRead.status).toBe("ready");
    expect(secondRead.status).toBe("ready");
    if (firstRead.status === "ready") {
      expect(firstRead.payload.attachment?.uri).toBe("content://media/external/images/42");
    }
    expect(isShareHandleConsumed(handle, now)).toBe(false);

    // First consume claims the handle; second consume returns false (no duplicate creation).
    expect(await consumeStagedShareIntentOnce(handle, { now, nativeModuleOverride: mock })).toBe(true);
    expect(await consumeStagedShareIntentOnce(handle, { now, nativeModuleOverride: mock })).toBe(false);
    expect(isShareHandleConsumed(handle, now)).toBe(true);

    const afterConsume = await readStagedShareIntentForHandle(handle, {
      now,
      nativeModuleOverride: mock,
    });
    expect(afterConsume).toEqual({ status: "already_consumed" });
  });

  test("handles oversized text safely without splitting UTF-16 surrogate pairs and rejects unsafe attachments", () => {
    const emoji = "😀"; // 2 UTF-16 code units
    expect(truncateUtf16Safe(`a${emoji}`, 2)).toBe("a");
    expect(truncateUtf16Safe(`a${emoji}`, 3)).toBe(`a${emoji}`);

    const handle = "shr_11223344556677889900aabbccddeeff";
    const oversized = "x".repeat(MAX_STAGED_SHARE_TEXT_CHARS + 500);
    const parsed = parseStagedSharePayload(
      JSON.stringify({
        handle,
        text: oversized,
        title: "Long",
        url: "javascript:alert(1)",
        createdAt: 1_700_000_000_000,
        consumed: false,
        attachment: { uri: "file:///data/private/secret.db", mimeType: "application/octet-stream" },
      }),
      handle,
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.text.length).toBe(MAX_STAGED_SHARE_TEXT_CHARS);
    expect(parsed?.url).toBe("");
    expect(parsed?.attachment).toBeUndefined();
  });

  test("rejects expired staging entries and purges everything on session change", async () => {
    const { store, mock } = createMockNativeStaging();
    const handle = "shr_99887766554433221100ffeeddccbbaa";
    const createdAt = 1_700_000_000_000;
    store.set(
      handle,
      JSON.stringify({
        handle,
        text: "Old note",
        title: "",
        url: "",
        createdAt,
        consumed: false,
      }),
    );

    const expiredRead = await readStagedShareIntentForHandle(handle, {
      now: createdAt + SHARE_STAGING_TTL_MS + 1000,
      nativeModuleOverride: mock,
    });
    expect(expiredRead).toEqual({ status: "expired" });

    // Consume and purge on account switch / sign-out.
    expect(await consumeStagedShareIntentOnce(handle, { now: createdAt, nativeModuleOverride: mock })).toBe(true);
    const purgedCount = await purgeStagedShareIntentsOnSessionChange(mock);
    expect(purgedCount).toBe(1);
    expect(store.size).toBe(0);
    expect(isShareHandleConsumed(handle, createdAt)).toBe(false);
  });

  test("blocks URI scheme bypasses, encoded traversal, and own-package content:// authorities", () => {
    const handle = "shr_aabbccddeeff00112233445566778899";
    const blockedUris = [
      "file:///data/data/app.inkade.mobile/files/SQLite/inkade.db",
      "file:/data/data/app.inkade.mobile/files/SQLite/inkade.db",
      "file:%2f%2fdata%2fdata%2fapp.inkade.mobile%2fdatabases%2finkade.db",
      "javascript:alert(1)",
      "%2e%2e%2f%2e%2e%2fetc%2fpasswd",
      "%252e%252e%252fetc%252fpasswd",
      "content://app.inkade.mobile.fileprovider/cache/secret.db",
      "content://app.inkade.mobile/files/secret.db",
      "CONTENT://media/external/images/42",
      "dir/photo.png",
      "dir\\photo.png",
      "photo:alt.png",
    ];
    for (const uri of blockedUris) {
      const parsed = parseStagedSharePayload(
        JSON.stringify({
          handle,
          text: "",
          title: "",
          url: "",
          createdAt: 1_700_000_000_000,
          consumed: false,
          attachment: { uri, mimeType: "image/png", name: "x.png" },
        }),
        handle,
      );
      expect(parsed).toBeNull();
    }

    const allowedBasename = parseStagedSharePayload(
      JSON.stringify({
        handle,
        text: "",
        title: "",
        url: "",
        createdAt: 1_700_000_000_000,
        consumed: false,
        attachment: { uri: `${handle}_img.png`, mimeType: "image/png", name: "photo.png" },
      }),
      handle,
    );
    expect(allowedBasename?.attachment?.uri).toBe(`${handle}_img.png`);
  });

  test("does not mark handle consumed in KV when native consume fails", async () => {
    const handle = "shr_fedcba9876543210fedcba9876543210";
    const now = 1_700_000_000_000;
    let shouldFail = true;
    const mock: InkadeOfflineShellNativeModule = {
      hasBundledWebDist: () => Promise.resolve(false),
      configure: () => Promise.resolve(),
      readStagedShareIntent: () =>
        Promise.resolve(
          JSON.stringify({
            handle,
            text: "Retryable share",
            title: "",
            url: "",
            createdAt: now,
            consumed: false,
          }),
        ),
      consumeStagedShareIntent: () => Promise.resolve(!shouldFail),
      purgeStagedShareIntents: () => Promise.resolve(0),
    };

    expect(await consumeStagedShareIntentOnce(handle, { now, nativeModuleOverride: mock })).toBe(false);
    expect(isShareHandleConsumed(handle, now)).toBe(false);
    expect((await readStagedShareIntentForHandle(handle, { now, nativeModuleOverride: mock })).status).toBe("ready");

    shouldFail = false;
    expect(await consumeStagedShareIntentOnce(handle, { now, nativeModuleOverride: mock })).toBe(true);
    expect(isShareHandleConsumed(handle, now)).toBe(true);
  });
});

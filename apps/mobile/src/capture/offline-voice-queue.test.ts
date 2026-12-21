import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { asApiTokenId, asSpaceId, asUserId, asWorkspaceId } from "@inkade/core";
import { t as inkadeT } from "@inkade/i18n";
import { InkadeClient, type WhoAmIScopeResponse } from "@inkade/sdk";
import { QueryClient } from "@tanstack/react-query";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { readKvString, removeKvKey, writeKvString } from "../storage/kv.ts";
import { purgeMobileUserKvData } from "../storage/session-purge.ts";
import { useAppStore } from "../store/app-store.ts";
import { ensureRnModuleMocks, setExpoMediaMocksForTesting } from "../test-utils/rn-module-mocks.ts";
import type { NativeMediaAsset } from "./native-media-adapter.ts";
import type { QueuedVoiceCaptureSnapshot } from "./offline-voice-queue.ts";

let fsMod: typeof import("expo-file-system");
let transcribeVoiceCapture: typeof import("./capture-media-executors.ts").transcribeVoiceCapture;
let discardQueuedVoiceCapture: typeof import("./offline-voice-queue.ts").discardQueuedVoiceCapture;
let enqueueQueuedVoiceCapture: typeof import("./offline-voice-queue.ts").enqueueQueuedVoiceCapture;
let flushPendingVoiceQueueInBackground: typeof import("./offline-voice-queue.ts").flushPendingVoiceQueueInBackground;
let getLastCorruptVoiceQueueDiagnostic: typeof import("./offline-voice-queue.ts").getLastCorruptVoiceQueueDiagnostic;
let getQueuedVoiceCaptureForCurrentSession: typeof import("./offline-voice-queue.ts").getQueuedVoiceCaptureForCurrentSession;
let OfflineVoiceQueueCorruptError: typeof import("./offline-voice-queue.ts").OfflineVoiceQueueCorruptError;
let updateQueuedVoiceCaptureSnapshot: typeof import("./offline-voice-queue.ts").updateQueuedVoiceCaptureSnapshot;
let cleanupQueuedVoiceAssetIfUnreferenced: typeof import("./offline-voice-queue.ts").cleanupQueuedVoiceAssetIfUnreferenced;

function makeWhoami(overrides: Partial<WhoAmIScopeResponse> = {}): WhoAmIScopeResponse {
  return {
    workspaceId: asWorkspaceId("ws_voice_1"),
    serverInstanceId: "srv_voice_1",
    principalKind: "user",
    tokenId: null,
    tokenName: "Voice Tester",
    userId: asUserId("usr_voice_1"),
    scope: {
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: false,
    },
    visibleSpaces: [],
    effectiveSummary: {
      permission: "write",
      allowedSpaceIds: "*",
      includeDescendants: true,
      tagAllowlist: null,
      allowedEntityTypes: null,
      allowedTrustTiers: null,
      denyHardDelete: false,
    },
    ...overrides,
  };
}

function setConnectedSession(whoami: WhoAmIScopeResponse, baseUrl = "https://voice.inkade.test"): void {
  useAppStore.getState().setConnectionReady({
    baseUrl,
    authMode: whoami.principalKind === "token" ? "token" : "local-auto",
    ...(whoami.principalKind === "token" ? { token: "tok_secret" } : {}),
    whoami,
  });
}

async function seedPersistedAudioFile(uri: string): Promise<NativeMediaAsset> {
  await new fsMod.File("file:///mock-sandbox/seed-audio.m4a").copy(new fsMod.File(uri));
  return {
    filename: uri.split("/").pop() ?? "voice.m4a",
    mimeType: "audio/mp4",
    uri,
    persistedUri: uri,
    byteSize: 128,
    cleanup: () => {
      const f = new fsMod.File(uri);
      if (f.exists) f.delete();
    },
  };
}

function makeSnapshot(title: string): QueuedVoiceCaptureSnapshot {
  return {
    target: "inbox",
    captureMorphMode: "note",
    spaceId: asSpaceId("spc_voice_1"),
    title,
    tags: ["voice"],
    userNotesMarkdown: `- ${title}`,
    mode: "merge_notes",
    captureSource: "mobile_voice",
    captureClient: "inkade-mobile/ios",
  };
}

describe("@inkade/mobile offline-voice-queue multi-slot & principal isolation", () => {
  beforeAll(async () => {
    await ensureRnModuleMocks();
    fsMod = await import("expo-file-system");
    ({ transcribeVoiceCapture } = await import("./capture-media-executors.ts"));
    const queueMod = await import("./offline-voice-queue.ts");
    discardQueuedVoiceCapture = queueMod.discardQueuedVoiceCapture;
    enqueueQueuedVoiceCapture = queueMod.enqueueQueuedVoiceCapture;
    flushPendingVoiceQueueInBackground = queueMod.flushPendingVoiceQueueInBackground;
    getLastCorruptVoiceQueueDiagnostic = queueMod.getLastCorruptVoiceQueueDiagnostic;
    getQueuedVoiceCaptureForCurrentSession = queueMod.getQueuedVoiceCaptureForCurrentSession;
    OfflineVoiceQueueCorruptError = queueMod.OfflineVoiceQueueCorruptError;
    updateQueuedVoiceCaptureSnapshot = queueMod.updateQueuedVoiceCaptureSnapshot;
    cleanupQueuedVoiceAssetIfUnreferenced = queueMod.cleanupQueuedVoiceAssetIfUnreferenced;
  });

  beforeEach(() => {
    setExpoMediaMocksForTesting({ voiceSupported: true });
    purgeMobileUserKvData();
    removeKvKey(MOBILE_KV_KEYS.pendingVoiceQueue);
    useAppStore.getState().clearConnection();
    setConnectedSession(makeWhoami());
  });

  afterEach(() => {
    purgeMobileUserKvData();
    removeKvKey(MOBILE_KV_KEYS.pendingVoiceQueue);
    useAppStore.getState().clearConnection();
    setExpoMediaMocksForTesting(null);
  });

  test("2 back-to-back offline voice captures both survive in FIFO order and discarding head keeps the second", async () => {
    const uri1 = "file:///mock-sandbox/document/inkade-voice-recordings/memo-1.m4a";
    const uri2 = "file:///mock-sandbox/document/inkade-voice-recordings/memo-2.m4a";
    const asset1 = await seedPersistedAudioFile(uri1);
    const asset2 = await seedPersistedAudioFile(uri2);

    const rec1 = enqueueQueuedVoiceCapture(asset1, makeSnapshot("First capture"));
    const rec2 = enqueueQueuedVoiceCapture(asset2, makeSnapshot("Second capture"));

    expect(rec1).not.toBeNull();
    expect(rec2).not.toBeNull();
    expect(rec1!.id).not.toBe(rec2!.id);

    const raw = readKvString(MOBILE_KV_KEYS.pendingVoiceQueue);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!) as Array<{ readonly id: string; readonly principalKey?: string }>;
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed.map((item) => item.id)).toEqual([rec1!.id, rec2!.id]);
    expect(parsed.map((item) => item.principalKey)).toEqual(["user:usr_voice_1", "user:usr_voice_1"]);

    expect(getQueuedVoiceCaptureForCurrentSession()?.record.id).toBe(rec1!.id);

    await discardQueuedVoiceCapture(rec1!.id, { deleteFile: true });
    expect(new fsMod.File(uri1).exists).toBe(false);
    expect(new fsMod.File(uri2).exists).toBe(true);
    expect(getQueuedVoiceCaptureForCurrentSession()?.record.id).toBe(rec2!.id);
  });

  test("updateQueuedVoiceCaptureSnapshot updates the targeted slot without overwriting sibling captures", async () => {
    const asset1 = await seedPersistedAudioFile(
      "file:///mock-sandbox/document/inkade-voice-recordings/update-1.m4a",
    );
    const asset2 = await seedPersistedAudioFile(
      "file:///mock-sandbox/document/inkade-voice-recordings/update-2.m4a",
    );
    const rec1 = enqueueQueuedVoiceCapture(asset1, makeSnapshot("First"));
    const rec2 = enqueueQueuedVoiceCapture(asset2, makeSnapshot("Second"));
    expect(rec1).not.toBeNull();
    expect(rec2).not.toBeNull();

    const updated = updateQueuedVoiceCaptureSnapshot(rec2!.id, makeSnapshot("Second edited"));
    expect(updated).not.toBeNull();
    expect(updated!.id).toBe(rec2!.id);
    expect(updated!.snapshot.title).toBe("Second edited");

    const parsed = JSON.parse(readKvString(MOBILE_KV_KEYS.pendingVoiceQueue)!) as Array<{
      readonly id: string;
      readonly snapshot: { readonly title?: string };
    }>;
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.id).toBe(rec1!.id);
    expect(parsed[0]?.snapshot.title).toBe("First");
    expect(parsed[1]?.id).toBe(rec2!.id);
    expect(parsed[1]?.snapshot.title).toBe("Second edited");
  });

  test("isolates queue records by principalKey and fails closed when both userId and tokenId are null", async () => {
    const assetUser = await seedPersistedAudioFile(
      "file:///mock-sandbox/document/inkade-voice-recordings/user-a.m4a",
    );
    const assetToken = await seedPersistedAudioFile(
      "file:///mock-sandbox/document/inkade-voice-recordings/token-b.m4a",
    );
    const assetNoPrincipal = await seedPersistedAudioFile(
      "file:///mock-sandbox/document/inkade-voice-recordings/none.m4a",
    );

    const userRec = enqueueQueuedVoiceCapture(assetUser, makeSnapshot("User A note"));
    expect(userRec).not.toBeNull();
    expect((userRec as { readonly principalKey?: string }).principalKey).toBe("user:usr_voice_1");

    // Switch to token principal in the same workspace: must not see or overwrite User A's record.
    setConnectedSession(
      makeWhoami({
        principalKind: "token",
        userId: null,
        tokenId: asApiTokenId("tok_voice_2"),
      }),
    );
    expect(getQueuedVoiceCaptureForCurrentSession()).toBeNull();
    expect(updateQueuedVoiceCaptureSnapshot(userRec!.id, makeSnapshot("Hijacked"))).toBeNull();

    const tokenRec = enqueueQueuedVoiceCapture(assetToken, makeSnapshot("Token B note"));
    expect(tokenRec).not.toBeNull();
    expect((tokenRec as { readonly principalKey?: string }).principalKey).toBe("token:tok_voice_2");
    expect(getQueuedVoiceCaptureForCurrentSession()?.record.id).toBe(tokenRec!.id);

    // Fail-closed when both userId and tokenId are null.
    setConnectedSession(
      makeWhoami({
        principalKind: "user",
        userId: null,
        tokenId: null,
      }),
    );
    expect(getQueuedVoiceCaptureForCurrentSession()).toBeNull();
    expect(enqueueQueuedVoiceCapture(assetNoPrincipal, makeSnapshot("No principal"))).toBeNull();

    // Legacy single-object JSON is rejected (zero-compatibility fail-closed).
    setConnectedSession(makeWhoami());
    writeKvString(
      MOBILE_KV_KEYS.pendingVoiceQueue,
      JSON.stringify({
        id: "vq_legacy",
        baseUrl: "https://voice.inkade.test",
        workspaceId: "ws_voice_1",
        asset: {
          filename: "legacy.m4a",
          mimeType: "audio/mp4",
          uri: "file:///mock-sandbox/legacy.m4a",
          byteSize: 10,
        },
        snapshot: makeSnapshot("Legacy"),
        createdAt: Date.now(),
      }),
    );
    expect(getQueuedVoiceCaptureForCurrentSession()).toBeNull();
  });

  test("purgeMobileUserKvData deletes multi-slot queue KV metadata and all persistedUri audio files", async () => {
    const uri1 = "file:///mock-sandbox/document/inkade-voice-recordings/purge-1.m4a";
    const uri2 = "file:///mock-sandbox/document/inkade-voice-recordings/purge-2.m4a";
    const asset1 = await seedPersistedAudioFile(uri1);
    const asset2 = await seedPersistedAudioFile(uri2);
    enqueueQueuedVoiceCapture(asset1, makeSnapshot("Purge 1"));
    enqueueQueuedVoiceCapture(asset2, makeSnapshot("Purge 2"));

    expect(new fsMod.File(uri1).exists).toBe(true);
    expect(new fsMod.File(uri2).exists).toBe(true);
    expect(readKvString(MOBILE_KV_KEYS.pendingVoiceQueue)).not.toBeNull();

    purgeMobileUserKvData();

    expect(readKvString(MOBILE_KV_KEYS.pendingVoiceQueue)).toBeNull();
    expect(new fsMod.File(uri1).exists).toBe(false);
    expect(new fsMod.File(uri2).exists).toBe(false);
    expect(getQueuedVoiceCaptureForCurrentSession()).toBeNull();
  });

  test("discarding one of two records sharing a persistedUri preserves the file until the last reference is removed", async () => {
    const sharedUri = "file:///mock-sandbox/document/inkade-voice-recordings/shared.m4a";
    const asset1 = await seedPersistedAudioFile(sharedUri);
    const asset2: NativeMediaAsset = { ...asset1 };
    const rec1 = enqueueQueuedVoiceCapture(asset1, makeSnapshot("Shared 1"));
    const rec2 = enqueueQueuedVoiceCapture(asset2, makeSnapshot("Shared 2"));

    await discardQueuedVoiceCapture(rec1!.id, { deleteFile: true });
    expect(new fsMod.File(sharedUri).exists).toBe(true);

    await discardQueuedVoiceCapture(rec2!.id, { deleteFile: true });
    expect(new fsMod.File(sharedUri).exists).toBe(false);
    expect(readKvString(MOBILE_KV_KEYS.pendingVoiceQueue)).toBeNull();
  });

  test("uploading first of two queued items sharing persistedUri keeps the shared file on disk", async () => {
    const sharedUri = "file:///mock-sandbox/document/inkade-voice-recordings/shared-upload.m4a";
    const asset1 = await seedPersistedAudioFile(sharedUri);
    const asset2: NativeMediaAsset = { ...asset1 };
    const rec1 = enqueueQueuedVoiceCapture(asset1, makeSnapshot("Shared upload 1"));
    enqueueQueuedVoiceCapture(asset2, makeSnapshot("Shared upload 2"));

    const client = new InkadeClient({
      baseUrl: "https://voice.inkade.test",
      token: "tok_voice",
      fetch: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              text: "ok",
              language: "en",
              durationSec: 2,
              attachmentId: "att_shared_1",
              assetId: "ast_shared_1",
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          ),
        ),
    });

    const outcome = await transcribeVoiceCapture({
      asset: asset1,
      client,
      isOnline: true,
      target: "inbox",
      spaceId: asSpaceId("spc_voice_1"),
      title: "Shared upload 1",
      tags: [],
      showToast: () => "toast_1",
      t: inkadeT,
      uploadFileUri: () =>
        Promise.resolve({
          status: 201,
          body: JSON.stringify({
            text: "ok",
            language: "en",
            durationSec: 2,
            attachmentId: "att_shared_1",
            assetId: "ast_shared_1",
          }),
        }),
    });
    expect(outcome.ok).toBe(true);
    expect(new fsMod.File(sharedUri).exists).toBe(true);

    await discardQueuedVoiceCapture(rec1!.id, { deleteFile: false });
    expect(new fsMod.File(sharedUri).exists).toBe(true);
  });

  test("session purge during in-flight background flush aborts post-upload side effects and remaining slots", async () => {
    const uri1 = "file:///mock-sandbox/document/inkade-voice-recordings/inflight-1.m4a";
    const uri2 = "file:///mock-sandbox/document/inkade-voice-recordings/inflight-2.m4a";
    const asset1 = await seedPersistedAudioFile(uri1);
    const asset2 = await seedPersistedAudioFile(uri2);
    enqueueQueuedVoiceCapture(asset1, makeSnapshot("Inflight 1"));
    enqueueQueuedVoiceCapture(asset2, makeSnapshot("Inflight 2"));

    let resolveUpload!: (res: Response) => void;
    let uploadCalls = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (() => {
      uploadCalls += 1;
      return new Promise<Response>((resolve) => {
        resolveUpload = resolve;
      });
    }) as unknown as typeof globalThis.fetch;

    const client = new InkadeClient({
      baseUrl: "https://voice.inkade.test",
      token: "tok_voice",
      fetch: globalThis.fetch,
    });
    const refreshBefore = useAppStore.getState().webRefreshNonce;
    const toastsBefore = useAppStore.getState().toasts.length;
    const queryClient = new QueryClient();
    useAppStore.getState().setIsOnline(true);

    try {
      const flushPromise = flushPendingVoiceQueueInBackground({
        client,
        queryClient,
        t: inkadeT,
        onRetry: () => undefined,
      });

      for (let i = 0; i < 20 && uploadCalls === 0; i += 1) {
        await new Promise((r) => setTimeout(r, 5));
      }
      expect(uploadCalls).toBe(1);

      purgeMobileUserKvData();

      resolveUpload(
        new Response(
          JSON.stringify({
            text: "late response",
            language: "en",
            durationSec: 2,
            attachmentId: "att_late_1",
            assetId: "ast_late_1",
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        ),
      );
      await flushPromise;

      expect(useAppStore.getState().webRefreshNonce).toBe(refreshBefore);
      expect(useAppStore.getState().toasts.length).toBe(toastsBefore);
      expect(uploadCalls).toBe(1);
    } finally {
      globalThis.fetch = origFetch;
      queryClient.clear();
    }
  });

  test("session purge aborts the in-flight voice upload AbortSignal immediately", async () => {
    const uri = "file:///mock-sandbox/document/inkade-voice-recordings/abort-on-purge.m4a";
    const asset = await seedPersistedAudioFile(uri);
    const { createVoiceUploadAbortController, getVoicePurgeEpoch } = await import(
      "./offline-voice-queue.ts"
    );
    const startEpoch = getVoicePurgeEpoch();
    const uploadAbort = createVoiceUploadAbortController();
    let sawAbort = false;
    uploadAbort.controller.signal.addEventListener("abort", () => {
      sawAbort = true;
    });
    const client = new InkadeClient({
      baseUrl: "https://voice.inkade.test",
      token: "tok_voice",
      fetch: () => new Promise<Response>(() => undefined),
    });

    try {
      const pending = transcribeVoiceCapture({
        asset,
        client,
        isOnline: true,
        target: "inbox",
        spaceId: asSpaceId("spc_voice_1"),
        title: "Abort me",
        tags: [],
        showToast: () => "toast_never",
        t: inkadeT,
        signal: uploadAbort.controller.signal,
        isStale: () => getVoicePurgeEpoch() !== startEpoch,
        uploadFileUri: (req) =>
          new Promise((_resolve, reject) => {
            req.signal?.addEventListener("abort", () => {
              reject(new Error("native uploader aborted"));
            });
          }),
      });
      purgeMobileUserKvData();
      const outcome = await pending;
      expect(sawAbort).toBe(true);
      expect(outcome.ok).toBe(false);
    } finally {
      uploadAbort.release();
    }
  });

  test("session purge during in-flight background flush suppresses error toast and skips cleanup when upload rejects", async () => {
    const uri1 = "file:///mock-sandbox/document/inkade-voice-recordings/inflight-err-1.m4a";
    const uri2 = "file:///mock-sandbox/document/inkade-voice-recordings/inflight-err-2.m4a";
    const asset1 = await seedPersistedAudioFile(uri1);
    const asset2 = await seedPersistedAudioFile(uri2);
    enqueueQueuedVoiceCapture(asset1, makeSnapshot("Inflight Err 1"));
    enqueueQueuedVoiceCapture(asset2, makeSnapshot("Inflight Err 2"));

    let rejectUpload!: (err: Error) => void;
    let uploadCalls = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (() => {
      uploadCalls += 1;
      return new Promise<Response>((_resolve, reject) => {
        rejectUpload = reject;
      });
    }) as unknown as typeof globalThis.fetch;

    const client = new InkadeClient({
      baseUrl: "https://voice.inkade.test",
      token: "tok_voice",
      fetch: globalThis.fetch,
    });
    const toastsBefore = useAppStore.getState().toasts.length;
    const queryClient = new QueryClient();
    useAppStore.getState().setIsOnline(true);

    try {
      const flushPromise = flushPendingVoiceQueueInBackground({
        client,
        queryClient,
        t: inkadeT,
        onRetry: () => undefined,
      });

      for (let i = 0; i < 20 && uploadCalls === 0; i += 1) {
        await new Promise((r) => setTimeout(r, 5));
      }
      expect(uploadCalls).toBe(1);

      purgeMobileUserKvData();
      rejectUpload(new Error("network failed after purge"));
      await flushPromise;

      expect(useAppStore.getState().toasts.length).toBe(toastsBefore);
      expect(uploadCalls).toBe(1);
    } finally {
      globalThis.fetch = origFetch;
      queryClient.clear();
    }
  });

  test("transcribeVoiceCapture suppresses toast and cleanup when isStale is true on error or oversize", async () => {
    const uri = "file:///mock-sandbox/document/inkade-voice-recordings/stale-direct.m4a";
    const asset = await seedPersistedAudioFile(uri);
    const { CaptureMediaTooLargeError } = await import("./native-media-adapter.ts");
    let toastCalls = 0;
    let cleanupCalls = 0;
    const client = new InkadeClient({
      baseUrl: "https://voice.inkade.test",
      token: "tok_voice",
      fetch: () => Promise.reject(new Error("offline")),
    });

    const oversizeRes = await transcribeVoiceCapture({
      asset,
      client,
      isOnline: true,
      target: "inbox",
      spaceId: asSpaceId("spc_voice_1"),
      title: "Stale oversize",
      tags: [],
      showToast: () => {
        toastCalls += 1;
        return "toast_should_not_appear";
      },
      t: inkadeT,
      uploadFileUri: () => Promise.reject(new CaptureMediaTooLargeError(999)),
      cleanupAsset: () => {
        cleanupCalls += 1;
      },
      isStale: () => true,
    });
    expect(oversizeRes.ok).toBe(false);
    expect(toastCalls).toBe(0);
    expect(cleanupCalls).toBe(0);
    expect(new fsMod.File(uri).exists).toBe(true);
  });

  test("blank persistedUri falls back to uri when discarding queued voice capture", async () => {
    const uri = "file:///mock-sandbox/document/inkade-voice-recordings/blank-persisted.m4a";
    const asset = await seedPersistedAudioFile(uri);
    const rec = enqueueQueuedVoiceCapture({ ...asset, persistedUri: "   " }, makeSnapshot("Blank persisted"));
    expect(rec).not.toBeNull();
    expect(rec!.asset.persistedUri).toBeUndefined();

    // Inject raw KV record with empty persistedUri string to simulate corrupted/blank persisted metadata.
    const raw = JSON.parse(readKvString(MOBILE_KV_KEYS.pendingVoiceQueue)!) as Array<{
      asset: Record<string, unknown>;
    }>;
    raw[0]!.asset.persistedUri = "   ";
    writeKvString(MOBILE_KV_KEYS.pendingVoiceQueue, JSON.stringify(raw));

    await discardQueuedVoiceCapture(rec!.id, { deleteFile: true });
    expect(new fsMod.File(uri).exists).toBe(false);
    expect(readKvString(MOBILE_KV_KEYS.pendingVoiceQueue)).toBeNull();
  });

  test("corrupt queue JSON fails closed, quarantines raw payload to backup key, and refuses to overwrite with []", async () => {
    const uri = "file:///mock-sandbox/document/inkade-voice-recordings/corrupt-preserve.m4a";
    const asset = await seedPersistedAudioFile(uri);
    const corruptRaw = "{corrupt-voice-queue-payload";
    writeKvString(MOBILE_KV_KEYS.pendingVoiceQueue, corruptRaw);

    expect(() => getQueuedVoiceCaptureForCurrentSession()).toThrow(OfflineVoiceQueueCorruptError);
    expect(() => enqueueQueuedVoiceCapture(asset, makeSnapshot("Must not overwrite"))).toThrow(
      OfflineVoiceQueueCorruptError,
    );
    expect(() => updateQueuedVoiceCaptureSnapshot("vq_any", makeSnapshot("Must not update"))).toThrow(
      OfflineVoiceQueueCorruptError,
    );
    let discardErr: unknown = null;
    try {
      await discardQueuedVoiceCapture("vq_any", { deleteFile: true });
    } catch (err) {
      discardErr = err;
    }
    expect(discardErr).toBeInstanceOf(OfflineVoiceQueueCorruptError);
    let cleanupErr: unknown = null;
    try {
      await cleanupQueuedVoiceAssetIfUnreferenced(asset);
    } catch (err) {
      cleanupErr = err;
    }
    expect(cleanupErr).toBeInstanceOf(OfflineVoiceQueueCorruptError);

    expect(readKvString(MOBILE_KV_KEYS.pendingVoiceQueue)).toBe(corruptRaw);
    expect(readKvString(MOBILE_KV_KEYS.pendingVoiceQueueBackup)).toBe(corruptRaw);
    expect(getLastCorruptVoiceQueueDiagnostic()).toMatchObject({
      key: MOBILE_KV_KEYS.pendingVoiceQueue,
      backupKey: MOBILE_KV_KEYS.pendingVoiceQueueBackup,
      backupPersisted: true,
    });
    expect(new fsMod.File(uri).exists).toBe(true);

    purgeMobileUserKvData();
    expect(readKvString(MOBILE_KV_KEYS.pendingVoiceQueue)).toBeNull();
    expect(readKvString(MOBILE_KV_KEYS.pendingVoiceQueueBackup)).toBeNull();
    expect(getLastCorruptVoiceQueueDiagnostic()).toBeNull();
  });
});

import { beforeEach, describe, expect, test } from "bun:test";
import { asApiTokenId, asWorkspaceId } from "@inkade/core";
import { SharedFenceWriteBlockedError } from "@inkade/client-runtime/controllers";
import { useAppStore } from "../store/app-store.ts";
import {
  getMobileSessionLifecycleController,
  handleMobileAuthLifecycleEvent,
  isMobileLifecycleWriteAllowed,
  reconcileMobileSessionFenceOnStartup,
  resetMobileSessionLifecycleForTesting,
  resumeMobileSessionAfterRelogin,
} from "./mobile-session-lifecycle.ts";
import type { OfflineSyncController } from "./offline-sync-controller.ts";
import {
  inspectPersistedMobileCrashDraftEnvelope,
  readIsolatedOwnerDrafts,
} from "../storage/draft-safety-store.ts";
import { MOBILE_KV_KEYS, MOBILE_KV_PREFIXES } from "../storage/keys.ts";
import { readKvString, removeKvKey, writeKvString } from "../storage/kv.ts";
import { createMobilePlatformSessionAdapter } from "./mobile-session-adapter.ts";
import {
  getLastCorruptMobileFenceDiagnostic,
  inspectPersistedFenceSync,
  readPersistedFenceSync,
  writePersistedFenceSync,
} from "./mobile-session-storage.ts";

const VALID_MOBILE_FENCE = {
  generation: 2,
  endpoint: "https://inkade.test",
  accountId: "user:u1",
  sessionId: "token:t1",
  ownerKey: "https://inkade.test::user:u1",
  reason: "token_revoked" as const,
  retryPending: false,
  quarantinedNamespaces: ["ns_1"],
  fencedAt: "2026-12-20T00:00:00.000Z",
};

describe("mobile-session-storage persistence boundary", () => {
  beforeEach(() => {
    removeKvKey(MOBILE_KV_KEYS.sessionGenerationFence);
  });

  test("rejects unknown reason and corrupt JSON without removing or overwriting raw key", () => {
    const unknownReasonRaw = JSON.stringify({
      generation: 2,
      endpoint: "https://inkade.test",
      accountId: "u",
      sessionId: "s",
      ownerKey: "o",
      reason: "future_reason",
      retryPending: false,
      quarantinedNamespaces: [],
      fencedAt: "2026-12-20T00:00:00.000Z",
    });
    writeKvString(MOBILE_KV_KEYS.sessionGenerationFence, unknownReasonRaw);

    const unknownInspected = inspectPersistedFenceSync();
    expect(unknownInspected.status).toBe("corrupt");
    if (unknownInspected.status === "corrupt") {
      expect(unknownInspected.reason).toBe("unknown_reason");
      expect(unknownInspected.raw).toBe(unknownReasonRaw);
    }
    expect(getLastCorruptMobileFenceDiagnostic()?.reason).toBe("unknown_reason");
    expect(readPersistedFenceSync()).toBeNull();
    expect(readKvString(MOBILE_KV_KEYS.sessionGenerationFence)).toBe(unknownReasonRaw);
    expect(() => writePersistedFenceSync(VALID_MOBILE_FENCE)).toThrow(SharedFenceWriteBlockedError);
    expect(readKvString(MOBILE_KV_KEYS.sessionGenerationFence)).toBe(unknownReasonRaw);

    writeKvString(MOBILE_KV_KEYS.sessionGenerationFence, "{bad");
    const jsonInspected = inspectPersistedFenceSync();
    expect(jsonInspected.status).toBe("corrupt");
    if (jsonInspected.status === "corrupt") {
      expect(jsonInspected.reason).toBe("invalid_json");
    }
    expect(getLastCorruptMobileFenceDiagnostic()?.reason).toBe("invalid_json");
    expect(readPersistedFenceSync()).toBeNull();
    expect(readKvString(MOBILE_KV_KEYS.sessionGenerationFence)).toBe("{bad");
    expect(() => writePersistedFenceSync(VALID_MOBILE_FENCE)).toThrow(SharedFenceWriteBlockedError);
    expect(readKvString(MOBILE_KV_KEYS.sessionGenerationFence)).toBe("{bad");
  });

  test("filters non-string and empty entries in quarantinedNamespaces and tolerates missing fencedAt", () => {
    writeKvString(
      MOBILE_KV_KEYS.sessionGenerationFence,
      JSON.stringify({
        generation: 4,
        endpoint: "https://inkade.test",
        accountId: "u",
        sessionId: "s",
        ownerKey: "o",
        reason: "user_confirmed",
        retryPending: true,
        quarantinedNamespaces: ["ns_a", "", 123, null, "ns_b"],
      }),
    );

    const fence = readPersistedFenceSync();
    expect(fence?.generation).toBe(4);
    expect(fence?.reason).toBe("user_confirmed");
    expect(fence?.retryPending).toBe(true);
    expect(fence?.quarantinedNamespaces).toEqual(["ns_a", "ns_b"]);
    expect(getLastCorruptMobileFenceDiagnostic()).toBeNull();
  });

  test("shared mobile draft envelope codec retains corrupt raw drafts for escape export", async () => {
    const key = `${MOBILE_KV_PREFIXES.crashDraft}doc_corrupt_export`;
    const corruptRaw = "{not-json-draft";
    writeKvString(key, corruptRaw);
    try {
      const inspected = inspectPersistedMobileCrashDraftEnvelope(
        corruptRaw,
        "doc_corrupt_export",
        key,
      );
      expect(inspected.status).toBe("corrupt");
      if (inspected.status === "corrupt") {
        expect(inspected.reason).toBe("invalid_json");
        expect(inspected.raw).toBe(corruptRaw);
      }

      const adapter = createMobilePlatformSessionAdapter(() => 1);
      const drafts = await adapter.exportSupplementalEscapeDrafts?.();
      const preserved = drafts?.find((d) => d.id === "draft:doc_corrupt_export");
      expect(preserved?.contentMarkdown).toBe(corruptRaw);
      expect(readKvString(key)).toBe(corruptRaw);
    } finally {
      removeKvKey(key);
    }
  });

  test("F1: corrupt or unknown-reason fence fails closed across boot reconcile, write guard, controller reuse, and relogin", async () => {
    const cases: readonly { readonly name: string; readonly raw: string }[] = [
      { name: "invalid_json", raw: "{bad-fence-json" },
      {
        name: "unknown_reason",
        raw: JSON.stringify({
          generation: 9,
          endpoint: "https://inkade.test",
          accountId: "user:u1",
          sessionId: "token:t1",
          ownerKey: "https://inkade.test::user:u1",
          reason: "future_reason",
          retryPending: false,
          quarantinedNamespaces: ["ns_corrupt_q"],
          fencedAt: "2026-12-20T00:00:00.000Z",
        }),
      },
    ];
    let resumeCalls = 0;
    const mockSyncController = {
      resumeAfterRelogin: () => {
        resumeCalls += 1;
        return Promise.resolve();
      },
    } as Pick<OfflineSyncController, "resumeAfterRelogin"> as OfflineSyncController;

    for (const tc of cases) {
      try {
        writeKvString(MOBILE_KV_KEYS.sessionGenerationFence, tc.raw);
        resetMobileSessionLifecycleForTesting({ preservePersistedFence: true });

        // Cold boot reconcile must fail closed and keep raw KV key untouched.
        const boot = await reconcileMobileSessionFenceOnStartup();
        expect(boot.fenced, `${tc.name} boot.fenced`).toBe(true);
        const snap = getMobileSessionLifecycleController().getSnapshot();
        expect(snap.phase, `${tc.name} phase`).toBe("cleanup_failed");
        expect(snap.sharedWritesBlocked, `${tc.name} sharedWritesBlocked`).toBe(true);
        expect(isMobileLifecycleWriteAllowed(), `${tc.name} write allowed (no ns)`).toBe(false);
        expect(isMobileLifecycleWriteAllowed("ns_corrupt_q"), `${tc.name} write allowed (ns)`).toBe(false);
        expect(readKvString(MOBILE_KV_KEYS.sessionGenerationFence), `${tc.name} raw preserved`).toBe(tc.raw);

        // Store update / controller reuse must NOT reset generation to 1 or spawn an active controller.
        useAppStore.getState().setConnectionReady({
          baseUrl: "https://inkade.test",
          authMode: "token",
          token: "tok_f1",
          whoami: {
            workspaceId: asWorkspaceId("ws_f1"),
            principalKind: "token",
            tokenId: asApiTokenId("tok_f1"),
            tokenName: "Mobile",
            userId: null,
            scope: {
              permission: "admin",
              spaceIds: "*",
              includeDescendants: true,
              denyHardDelete: false,
            },
            visibleSpaces: [],
            effectiveSummary: {
              permission: "admin",
              allowedSpaceIds: "*",
              includeDescendants: true,
              tagAllowlist: null,
              allowedEntityTypes: null,
              allowedTrustTiers: null,
              denyHardDelete: false,
              allowGovernanceMutation: false,
            },
          },
        });
        const afterStoreSnap = getMobileSessionLifecycleController().getSnapshot();
        expect(afterStoreSnap.phase, `${tc.name} after store phase`).toBe("cleanup_failed");
        expect(afterStoreSnap.sharedWritesBlocked, `${tc.name} after store blocked`).toBe(true);
        expect(isMobileLifecycleWriteAllowed("ns_corrupt_q"), `${tc.name} after store write`).toBe(false);

        // Relogin resume must refuse to reopen writes/sync when fence is corrupt.
        const resumed = await resumeMobileSessionAfterRelogin({ controller: mockSyncController });
        expect(resumed, `${tc.name} resume`).toBe(false);
        expect(resumeCalls, `${tc.name} resumeCalls`).toBe(0);
        expect(readKvString(MOBILE_KV_KEYS.sessionGenerationFence), `${tc.name} raw still preserved`).toBe(tc.raw);
      } finally {
        useAppStore.getState().clearConnection();
        resetMobileSessionLifecycleForTesting();
      }
    }

    // Mid-session fence corruption must also fail closed on write guard and relogin resume.
    try {
      resetMobileSessionLifecycleForTesting();
      expect(isMobileLifecycleWriteAllowed("ns_live")).toBe(true);
      writeKvString(MOBILE_KV_KEYS.sessionGenerationFence, "{mid-session-corrupt");
      expect(isMobileLifecycleWriteAllowed("ns_live")).toBe(false);
      expect(await resumeMobileSessionAfterRelogin({ controller: mockSyncController })).toBe(false);
      expect(resumeCalls).toBe(0);
      expect(readKvString(MOBILE_KV_KEYS.sessionGenerationFence)).toBe("{mid-session-corrupt");
    } finally {
      resetMobileSessionLifecycleForTesting();
    }
  });

  test("corrupt fence does not block forced TOKEN_REVOKED cleanup or credential clear on mobile", async () => {
    const raw = "{corrupt-mobile-revoke-fence";
    const crashKey = `${MOBILE_KV_PREFIXES.crashDraft}doc_m_rev_corrupt`;
    const crashRaw = "{corrupt-mobile-crash-before-revoke";
    try {
      useAppStore.getState().setConnectionReady({
        baseUrl: "https://inkade.test",
        authMode: "token",
        token: "tok_m_rev",
        whoami: {
          workspaceId: asWorkspaceId("ws_m_rev"),
          principalKind: "token",
          tokenId: asApiTokenId("tok_m_rev"),
          tokenName: "Mobile",
          userId: null,
          scope: {
            permission: "admin",
            spaceIds: "*",
            includeDescendants: true,
            denyHardDelete: false,
          },
          visibleSpaces: [],
          effectiveSummary: {
            permission: "admin",
            allowedSpaceIds: "*",
            includeDescendants: true,
            tagAllowlist: null,
            allowedEntityTypes: null,
            allowedTrustTiers: null,
            denyHardDelete: false,
            allowGovernanceMutation: false,
          },
        },
      });
      resetMobileSessionLifecycleForTesting();
      const activeIdentity = getMobileSessionLifecycleController().getSnapshot().identity;
      expect(activeIdentity).not.toBeNull();
      writeKvString(crashKey, crashRaw);
      writeKvString(MOBILE_KV_KEYS.sessionGenerationFence, raw);
      await reconcileMobileSessionFenceOnStartup();

      const outcome = await handleMobileAuthLifecycleEvent({
        kind: "token_revoked",
        code: "TOKEN_REVOKED",
        message: "401 revoked",
      });
      expect(outcome.handled).toBe(true);
      expect(outcome.action).toBe("token_revoked_cleanup_failed");
      expect(outcome.localCleared).toBe(false);
      expect(outcome.retryRequired).toBe(true);
      expect(outcome.isolatedDraftCount).toBeGreaterThanOrEqual(1);
      if (activeIdentity) {
        expect(
          readIsolatedOwnerDrafts(activeIdentity.ownerKey).some(
            (d) => d.contentMarkdown === crashRaw,
          ),
        ).toBe(true);
      }
      expect(useAppStore.getState().connection.status).not.toBe("connected");
      expect(useAppStore.getState().connection.status).toBe("error");
      expect(readKvString(MOBILE_KV_KEYS.sessionGenerationFence)).toBe(raw);
      expect(getMobileSessionLifecycleController().getSnapshot().sharedWritesBlocked).toBe(true);
      expect(isMobileLifecycleWriteAllowed()).toBe(false);
    } finally {
      removeKvKey(crashKey);
      useAppStore.getState().clearConnection();
      resetMobileSessionLifecycleForTesting();
    }
  });
});

import { beforeEach, describe, expect, test } from "bun:test";
import { asApiTokenId, asDocumentId, asSpaceId, asWorkspaceId } from "@inkade/core";
import type { WhoAmIScopeResponse } from "@inkade/sdk";
import { MOBILE_KV_KEYS, MOBILE_THEME_PREF_KV_KEYS } from "../storage/keys.ts";
import { readKvString, removeKvKey, writeKvString } from "../storage/kv.ts";
import { createLocalVaultId } from "../storage/local-vault-id.ts";
import { useAppStore } from "./app-store.ts";
import { loadCachedWhoami, WHOAMI_CACHE_VERSION } from "./whoami-cache.ts";

const SAMPLE_WHOAMI: WhoAmIScopeResponse = {
  workspaceId: asWorkspaceId("ws_mobile_store"),
  principalKind: "token",
  tokenId: asApiTokenId("tok_ios_1"),
  tokenName: "iOS Thin Shell",
  userId: null,
  scope: {
    permission: "write",
    spaceIds: "*",
    includeDescendants: true,
    denyHardDelete: true,
  },
  effectiveSummary: {
    permission: "write",
    allowedSpaceIds: "*",
    includeDescendants: true,
    tagAllowlist: null,
    allowedEntityTypes: null,
    allowedTrustTiers: null,
    denyHardDelete: true,
  },
  visibleSpaces: [
    {
      id: asSpaceId("spc_daily"),
      workspaceId: asWorkspaceId("ws_mobile_store"),
      parentId: null,
      slug: "daily",
      name: "Daily",
      sortOrder: 0,
      archivedAt: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      icon: null,
      color: null,
      defaultKind: null,
      guidanceDocId: null,
    },
  ],
};

describe("@inkade/mobile app-store state machine & whoami cache", () => {
  beforeEach(() => {
    useAppStore.getState().clearConnection();
    useAppStore.setState({
      toasts: [],
      activeModalIds: [],
      webRefreshNonce: 0,
      isOnline: true,
      isSyncingQueue: false,
    });
    removeKvKey(MOBILE_KV_KEYS.readerToolbarPinned);
    useAppStore.setState({ readerToolbarPinned: false });
  });

  test("persists whoami cache on setConnectionReady and clears it on clearConnection/setConnectionUnconfigured", () => {
    useAppStore.getState().setConnectionConnecting("https://inkade.app", "token", "tok_1");
    expect(useAppStore.getState().connection.status).toBe("connecting");

    useAppStore.getState().setConnectionReady({
      baseUrl: "https://inkade.app",
      authMode: "token",
      token: "tok_1",
      whoami: SAMPLE_WHOAMI,
    });
    expect(useAppStore.getState().connection.status).toBe("connected");
    expect(loadCachedWhoami()).toEqual(SAMPLE_WHOAMI);

    useAppStore.getState().clearConnection();
    expect(useAppStore.getState().connection).toEqual({ status: "unconfigured" });
    expect(loadCachedWhoami()).toBeNull();

    // Fail-closed eviction: stale version or legacy scope keys are rejected and wiped.
    writeKvString(
      MOBILE_KV_KEYS.whoamiCache,
      JSON.stringify({ version: WHOAMI_CACHE_VERSION - 1, whoami: SAMPLE_WHOAMI }),
    );
    expect(loadCachedWhoami()).toBeNull();
    expect(readKvString(MOBILE_KV_KEYS.whoamiCache)).toBeNull();

    writeKvString(
      MOBILE_KV_KEYS.whoamiCache,
      JSON.stringify({
        version: WHOAMI_CACHE_VERSION,
        whoami: {
          ...SAMPLE_WHOAMI,
          effectiveSummary: {
            ...SAMPLE_WHOAMI.effectiveSummary,
            legacyField: ["article"],
          },
        },
      }),
    );
    expect(loadCachedWhoami()).toBeNull();
    expect(readKvString(MOBILE_KV_KEYS.whoamiCache)).toBeNull();
  });

  test("tracks sync state, bundled shell resolution, and caps toast stack to 3 items", () => {
    useAppStore.getState().setSyncState(true, 4, 1);
    expect(useAppStore.getState().isSyncingQueue).toBe(true);
    expect(useAppStore.getState().pendingMutationCount).toBe(4);
    expect(useAppStore.getState().deadLetterMutationCount).toBe(1);

    const ids = [1, 2, 3, 4].map((n) =>
      useAppStore.getState().showToast({ message: `Toast ${n}`, tone: "default" }, 60_000),
    );
    expect(useAppStore.getState().toasts).toHaveLength(3);
    expect(useAppStore.getState().toasts.map((t) => t.message)).toEqual([
      "Toast 2",
      "Toast 3",
      "Toast 4",
    ]);
    for (const id of ids) {
      useAppStore.getState().dismissToast(id);
    }
    expect(useAppStore.getState().toasts).toHaveLength(0);

    useAppStore.setState({ bundledShellOrigin: null, bundledShellResolved: false });
    expect(useAppStore.getState().bundledShellResolved).toBe(false);
    useAppStore.getState().setBundledShellOrigin("https://appassets.androidplatform.net");
    expect(useAppStore.getState().bundledShellResolved).toBe(true);
    expect(useAppStore.getState().bundledShellOrigin).toBe("https://appassets.androidplatform.net");
    useAppStore.getState().setBundledShellOrigin(null);
    expect(useAppStore.getState().bundledShellResolved).toBe(true);
    expect(useAppStore.getState().bundledShellOrigin).toBeNull();
  });

  test("persists activeWorkspaceId to KV and clears it on clearConnection", () => {
    expect(useAppStore.getState().activeWorkspaceId).toBeNull();
    expect(readKvString(MOBILE_KV_KEYS.activeWorkspaceId)).toBeNull();

    useAppStore.getState().setActiveWorkspaceId(asWorkspaceId("ws_team_alpha"));
    expect(useAppStore.getState().activeWorkspaceId).toBe(asWorkspaceId("ws_team_alpha"));
    expect(readKvString(MOBILE_KV_KEYS.activeWorkspaceId)).toBe("ws_team_alpha");

    useAppStore.getState().clearConnection();
    expect(useAppStore.getState().activeWorkspaceId).toBeNull();
    expect(readKvString(MOBILE_KV_KEYS.activeWorkspaceId)).toBeNull();
  });

  test("persists local-only readerToolbarPinned preference and keeps it out of remote theme sync keys", () => {
    expect(MOBILE_KV_KEYS.readerToolbarPinned).toBe("inkade:mobile:reader-toolbar-pinned");
    expect(useAppStore.getState().readerToolbarPinned).toBe(false);
    expect(readKvString(MOBILE_KV_KEYS.readerToolbarPinned)).toBeNull();
    const themeKvKeys: readonly string[] = MOBILE_THEME_PREF_KV_KEYS;
    expect(themeKvKeys).not.toContain(MOBILE_KV_KEYS.readerToolbarPinned);

    useAppStore.getState().setReaderToolbarPinned(true);
    expect(useAppStore.getState().readerToolbarPinned).toBe(true);
    expect(readKvString(MOBILE_KV_KEYS.readerToolbarPinned)).toBe("true");

    useAppStore.getState().setReaderToolbarPinned(false);
    expect(useAppStore.getState().readerToolbarPinned).toBe(false);
    expect(readKvString(MOBILE_KV_KEYS.readerToolbarPinned)).toBe("false");
  });

  test("invokes onDismiss for evicted toast when queue exceeds 3 items and tracks activeModalIds LIFO", () => {
    const dismissed: string[] = [];
    useAppStore.getState().showToast(
      {
        message: "First toast",
        tone: "default",
        onDismiss: () => dismissed.push("first"),
      },
      60_000,
    );
    useAppStore.getState().showToast(
      {
        message: "Second toast",
        tone: "default",
        onDismiss: () => dismissed.push("second"),
      },
      60_000,
    );
    useAppStore.getState().showToast({ message: "Third toast", tone: "default" }, 60_000);
    expect(dismissed).toEqual([]);

    // 4th toast evicts the oldest ("First toast") and triggers its onDismiss callback.
    useAppStore.getState().showToast({ message: "Fourth toast", tone: "default" }, 60_000);
    expect(dismissed).toEqual(["first"]);
    expect(useAppStore.getState().toasts.map((t) => t.message)).toEqual([
      "Second toast",
      "Third toast",
      "Fourth toast",
    ]);

    useAppStore.getState().pushActiveModal("modal_a");
    useAppStore.getState().pushActiveModal("modal_b");
    expect(useAppStore.getState().activeModalIds).toEqual(["modal_a", "modal_b"]);
    useAppStore.getState().removeActiveModal("modal_b");
    expect(useAppStore.getState().activeModalIds).toEqual(["modal_a"]);
    useAppStore.getState().removeActiveModal("modal_a");
    expect(useAppStore.getState().activeModalIds).toEqual([]);
  });

  test("B9c-2a P3: whoami cache preserves valid defaultKind and guidanceDocId and rejects invalid values", () => {
    const withSpaceFields: WhoAmIScopeResponse = {
      ...SAMPLE_WHOAMI,
      visibleSpaces: [
        {
          ...SAMPLE_WHOAMI.visibleSpaces[0]!,
          defaultKind: "article",
          guidanceDocId: asDocumentId("doc_guidance_space_1"),
        },
      ],
    };

    writeKvString(
      MOBILE_KV_KEYS.whoamiCache,
      JSON.stringify({ version: WHOAMI_CACHE_VERSION, whoami: withSpaceFields }),
    );
    expect(loadCachedWhoami()?.visibleSpaces[0]?.defaultKind).toBe("article");
    expect(loadCachedWhoami()?.visibleSpaces[0]?.guidanceDocId).toBe(
      asDocumentId("doc_guidance_space_1"),
    );

    // Omitted or null values normalize cleanly to null.
    const {
      defaultKind: _omitDefaultKind,
      guidanceDocId: _omitGuidanceDocId,
      ...legacySpace
    } = SAMPLE_WHOAMI.visibleSpaces[0]!;
    writeKvString(
      MOBILE_KV_KEYS.whoamiCache,
      JSON.stringify({
        version: WHOAMI_CACHE_VERSION,
        whoami: { ...SAMPLE_WHOAMI, visibleSpaces: [legacySpace] },
      }),
    );
    expect(loadCachedWhoami()?.visibleSpaces[0]?.defaultKind).toBeNull();
    expect(loadCachedWhoami()?.visibleSpaces[0]?.guidanceDocId).toBeNull();

    // Invalid defaultKind or blank guidanceDocId fail closed and evict cache.
    writeKvString(
      MOBILE_KV_KEYS.whoamiCache,
      JSON.stringify({
        version: WHOAMI_CACHE_VERSION,
        whoami: {
          ...SAMPLE_WHOAMI,
          visibleSpaces: [{ ...SAMPLE_WHOAMI.visibleSpaces[0]!, defaultKind: "invalid_kind" }],
        },
      }),
    );
    expect(loadCachedWhoami()).toBeNull();
    expect(readKvString(MOBILE_KV_KEYS.whoamiCache)).toBeNull();

    writeKvString(
      MOBILE_KV_KEYS.whoamiCache,
      JSON.stringify({
        version: WHOAMI_CACHE_VERSION,
        whoami: {
          ...SAMPLE_WHOAMI,
          visibleSpaces: [{ ...SAMPLE_WHOAMI.visibleSpaces[0]!, guidanceDocId: "   " }],
        },
      }),
    );
    expect(loadCachedWhoami()).toBeNull();
    expect(readKvString(MOBILE_KV_KEYS.whoamiCache)).toBeNull();
  });

  test("S4.3b: tracks first-class five-state sessionMode without faking connected status for local vaults", () => {
    const fakeVaultId = createLocalVaultId();
    useAppStore.getState().setLocalVaultSession(fakeVaultId);
    expect(useAppStore.getState().sessionMode).toBe("local_only");
    expect(useAppStore.getState().activeLocalVaultId).toBe(fakeVaultId);
    expect(useAppStore.getState().connection.status).toBe("unconfigured");

    // Online toggle or remote protocol block never overrides local_only.
    useAppStore.getState().setIsOnline(true);
    useAppStore.getState().setProtocolMismatchBlocked(true);
    expect(useAppStore.getState().sessionMode).toBe("local_only");
    expect(useAppStore.getState().protocolMismatchBlocked).toBe(false);

    // Bound online <-> offline transitions.
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://inkade.app",
      authMode: "token",
      token: "tok_1",
      whoami: SAMPLE_WHOAMI,
    });
    expect(useAppStore.getState().sessionMode).toBe("bound_online");
    expect(useAppStore.getState().activeLocalVaultId).toBeNull();
    useAppStore.getState().setIsOnline(false);
    expect(useAppStore.getState().sessionMode).toBe("bound_offline");

    // auth_expired survives setConnectionError so remote users are never silently moved to an empty local vault.
    useAppStore.getState().setSessionExpired(true, "expired");
    useAppStore.getState().setConnectionError("HTTP 401");
    expect(useAppStore.getState().sessionMode).toBe("auth_expired");

    // protocol_blocked takes precedence while on a remote session.
    useAppStore.getState().setProtocolMismatchBlocked(true);
    expect(useAppStore.getState().sessionMode).toBe("protocol_blocked");

    // Switching into a local vault must NOT silently clear an active protocolMismatchBlocked guard.
    useAppStore.getState().setLocalVaultSession(fakeVaultId);
    expect(useAppStore.getState().protocolMismatchBlocked).toBe(true);
    expect(useAppStore.getState().sessionMode).toBe("protocol_blocked");
  });
});

import { t as inkadeT } from "@inkade/i18n";
import { describe, expect, test } from "bun:test";
import { asSpaceId, asWorkspaceId, type BootstrapResponse, type WorkspaceSummary } from "@inkade/core";
import type { SessionBootAuthenticatedResponse, WhoAmIScopeResponse } from "@inkade/sdk";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { isLocalVaultId } from "../storage/local-vault-id.ts";
import { readActiveSessionModeIntent } from "../storage/local-vault-registry.ts";
import { useAppStore } from "../store/app-store.ts";
import { runMobileAppBootstrap } from "./bootstrap-logic.ts";
import { ensureOrCreateActiveLocalVaultId } from "./local-vault-bootstrap.ts";
import { guardLocalOnlyCapability } from "./local-only-capability-ui.ts";
import { isMobileWorkspaceReady, resolveMobileGateRedirect } from "./mobile-session-mode.ts";

const SAMPLE_WHOAMI: WhoAmIScopeResponse = {
  workspaceId: asWorkspaceId("ws_boot_1"),
  principalKind: "token",
  tokenId: "tok_boot_1" as WhoAmIScopeResponse["tokenId"],
  tokenName: "Boot Token",
  userId: null,
  scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
  effectiveSummary: {
    permission: "write",
    allowedSpaceIds: "*",
    includeDescendants: true,
    tagAllowlist: null,
    allowedEntityTypes: null,
    allowedTrustTiers: null,
    denyHardDelete: false,
  },
  visibleSpaces: [
    {
      id: asSpaceId("spc_1"),
      workspaceId: asWorkspaceId("ws_boot_1"),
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

const SAMPLE_BOOT: BootstrapResponse = {
  initialized: true,
  hasUsers: true,
  authMode: "better-auth",
  allowSignup: false,
  workspace: {
    id: asWorkspaceId("ws_boot_1"),
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
  serverInstanceId: "srv_boot_1",
};

const SAMPLE_SUMMARY: WorkspaceSummary = {
  spaces: [],
  pinnedDocuments: [],
  inboxCount: 0,
  openTaskCount: 0,
  attentionThreadsCount: 0,
  runningThreadsCount: 0,
  failedThreadsCount: 0,
  waitingThreadsCount: 0,
  unreadDigestDocsCount: 0,
  failedBriefingsCount: 0,
  tags: [],
  dailyActivity: [],
};

describe("local vault bootstrap & gate state machine (M01 / K08)", () => {
  test("creates once, reuses on relaunch, and fails closed on corrupt registry", () => {
    const kv = new Map<string, string>();
    const readKey = (k: string) => kv.get(k) ?? null;
    const writeKey = (k: string, v: string) => {
      kv.set(k, v);
    };

    const first = ensureOrCreateActiveLocalVaultId({ readKey, writeKey });
    expect(isLocalVaultId(first)).toBe(true);
    expect(readActiveSessionModeIntent(readKey)).toBe("local_only");

    const second = ensureOrCreateActiveLocalVaultId({ readKey, writeKey });
    expect(second).toBe(first);

    kv.set(MOBILE_KV_KEYS.localVaultRegistry, "{not-valid-json");
    expect(() => ensureOrCreateActiveLocalVaultId({ readKey, writeKey })).toThrow(/corrupt/i);
  });

  test("fresh install without credentials enters local_only, while existing 401 user NEVER creates a local vault", async () => {
    const kv = new Map<string, string>();
    const readKey = (k: string) => kv.get(k) ?? null;
    const writeKey = (k: string, v: string) => {
      kv.set(k, v);
    };
    let createdVaultId: string | null = null;
    let readyCalled = false;

    const fresh = await runMobileAppBootstrap({
      loadCredentials: () => Promise.resolve(null),
      loadCachedWhoami: () => null,
      isLocalVaultEnabled: () => true,
      ensureLocalVault: () => ensureOrCreateActiveLocalVaultId({ readKey, writeKey }),
      onLocalVaultReady: (id) => {
        readyCalled = true;
        createdVaultId = id;
      },
      fetchSessionBoot: () => {
        throw new Error("must not call network for fresh local vault");
      },
      onUnconfigured: () => {
        throw new Error("must enter local_only instead of unconfigured");
      },
      onConnecting: () => {},
      onConnected: () => {},
      onAuthError: () => {},
      onOfflineFallback: () => {},
      fallbackErrorMessage: "Unknown",
    });

    expect(fresh.kind).toBe("local_only");
    expect(readyCalled).toBe(true);
    expect(isLocalVaultId(createdVaultId)).toBe(true);

    let localVaultTouchedOn401 = false;
    let authErrCalled = false;
    const expired = await runMobileAppBootstrap({
      loadCredentials: () =>
        Promise.resolve({ baseUrl: "https://inkade.test", authMode: "token", token: "tok_old" }),
      loadCachedWhoami: () => SAMPLE_WHOAMI,
      isLocalVaultEnabled: () => true,
      ensureLocalVault: () => {
        localVaultTouchedOn401 = true;
        return ensureOrCreateActiveLocalVaultId({ readKey, writeKey });
      },
      onLocalVaultReady: () => {
        localVaultTouchedOn401 = true;
      },
      fetchSessionBoot: () =>
        Promise.resolve({
          bootstrap: SAMPLE_BOOT,
          authenticated: false,
          authStatus: "session_expired",
        }),
      onUnconfigured: () => {},
      onConnecting: () => {},
      onConnected: () => {},
      onAuthError: () => {
        authErrCalled = true;
      },
      onOfflineFallback: () => {},
      fallbackErrorMessage: "Unknown",
    });
    expect(expired.kind).toBe("auth_error");
    expect(authErrCalled).toBe(true);
    expect(localVaultTouchedOn401).toBe(false);

    const okBoot: SessionBootAuthenticatedResponse = {
      bootstrap: SAMPLE_BOOT,
      authenticated: true,
      authStatus: "authenticated",
      whoami: SAMPLE_WHOAMI,
      spaces: SAMPLE_WHOAMI.visibleSpaces,
      workspaceSummary: SAMPLE_SUMMARY,
    };
    const online = await runMobileAppBootstrap({
      loadCredentials: () =>
        Promise.resolve({ baseUrl: "https://inkade.test", authMode: "token", token: "tok_ok" }),
      loadCachedWhoami: () => null,
      isLocalVaultEnabled: () => true,
      fetchSessionBoot: () => Promise.resolve(okBoot),
      onUnconfigured: () => {},
      onConnecting: () => {},
      onConnected: () => {},
      onAuthError: () => {},
      onOfflineFallback: () => {},
      fallbackErrorMessage: "Unknown",
    });
    expect(online.kind).toBe("connected");
  });

  test("route gate helpers handle all five session modes and capability guard emits friendly toast", () => {
    expect(
      isMobileWorkspaceReady({
        connectionStatus: "unconfigured",
        sessionMode: "local_only",
        sessionExpired: false,
      }),
    ).toBe(true);
    expect(
      resolveMobileGateRedirect({
        connectionStatus: "unconfigured",
        sessionMode: "local_only",
        sessionExpired: false,
      }),
    ).toBeNull();
    expect(
      resolveMobileGateRedirect({
        connectionStatus: "error",
        sessionMode: "auth_expired",
        sessionExpired: true,
      }),
    ).toBe("/connect?mode=reauth");
    expect(
      resolveMobileGateRedirect({
        connectionStatus: "connected",
        sessionMode: "protocol_blocked",
        sessionExpired: false,
      }),
    ).toBeNull();

    const vaultId = ensureOrCreateActiveLocalVaultId({
      readKey: () => null,
      writeKey: () => undefined,
    });
    useAppStore.getState().setLocalVaultSession(vaultId);
    const allowed = guardLocalOnlyCapability("cloud_transcription", { t: inkadeT });
    expect(allowed).toBe(false);
    expect(useAppStore.getState().toasts.some((toast) => toast.tone === "warning")).toBe(true);
    useAppStore.getState().clearConnection();
  });
});

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  cloneDefaultUserPreferences,
  mergeUserPreferences,
  type UserPreferencesPatch,
  type UserPreferencesRecord,
} from "@inkade/core";
import { act } from "react";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../../test-utils/render-with-app.tsx";
import {
  PreferencesServerSyncBridge,
  usePreferencesStore,
} from "../preferences-store.ts";
import { resetPreferencesStoreForTests } from "../preferences-store.test-support.ts";

function createPreferencesTestClient(args: {
  readonly serverRecord: UserPreferencesRecord;
  readonly updatedAtAfterPatch: string;
  readonly sentPatches: UserPreferencesPatch[];
}) {
  return createTestInkadeClient((input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/api/v1/preferences") && method === "GET") {
      return Promise.resolve(
        new Response(JSON.stringify(args.serverRecord), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }
    if (url.includes("/api/v1/preferences") && method === "PATCH") {
      const bodyText = typeof init?.body === "string" ? init.body : "{}";
      const patch = JSON.parse(bodyText) as UserPreferencesPatch;
      args.sentPatches.push(patch);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            preferences: mergeUserPreferences(args.serverRecord.preferences, patch),
            updatedAt: args.updatedAtAfterPatch,
          } satisfies UserPreferencesRecord),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    return Promise.resolve(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  });
}

describe("PreferencesServerSyncBridge (usePreferencesBidirectionalSync delegation)", () => {
  let harness: WebDomHarness;
  let mounted: RenderedAppHandle | null = null;

  beforeEach(() => {
    harness = installWebDomHarness();
    resetPreferencesStoreForTests();
  });

  afterEach(async () => {
    if (mounted) {
      await mounted.unmount();
      mounted = null;
    }
    harness.cleanup();
  });

  test("pulls newer server preferences, queues offline edits, and flushes automatically on online", async () => {
    const serverRecord: UserPreferencesRecord = {
      preferences: mergeUserPreferences(cloneDefaultUserPreferences(), {
        library: { viewMode: "grid" },
        tasks: { viewMode: "board" },
      }),
      updatedAt: "2026-06-01T10:00:00.000Z",
    };
    const sentPatches: UserPreferencesPatch[] = [];
    const client = createPreferencesTestClient({
      serverRecord,
      updatedAtAfterPatch: "2026-06-01T10:05:00.000Z",
      sentPatches,
    });

    mounted = await renderWithApp(<PreferencesServerSyncBridge />, {
      container: harness.container,
      client,
    });

    await waitForCondition(
      () => usePreferencesStore.getState().preferences.library.viewMode === "grid",
      { label: "initial server preferences pull" },
    );
    expect(usePreferencesStore.getState().preferences.tasks.viewMode).toBe("board");
    expect(usePreferencesStore.getState().uiSkinId).toBe("inkade");

    await act(async () => {
      harness.window.dispatchEvent(new harness.window.Event("offline"));
      await Promise.resolve();
    });
    await act(async () => {
      usePreferencesStore.getState().setUiSkinId("minimal");
      usePreferencesStore.getState().setAccentPreset("sage");
      await Promise.resolve();
    });
    // Device-only appearance edits stay local and never enter pendingServerPatch.
    expect(usePreferencesStore.getState().pendingServerPatch).toBeNull();

    await act(async () => {
      usePreferencesStore.getState().updatePreferences({ reader: { fontSize: "lg" } });
      await Promise.resolve();
    });
    expect(usePreferencesStore.getState().pendingServerPatch?.reader?.fontSize).toBe("lg");
    expect(sentPatches).toHaveLength(0);

    await act(async () => {
      harness.window.dispatchEvent(new harness.window.Event("online"));
      await Promise.resolve();
    });

    await waitForCondition(() => sentPatches.length === 1, {
      label: "offline patch flushed after online event",
    });
    expect(sentPatches[0]?.reader?.fontSize).toBe("lg");
    await waitForCondition(() => usePreferencesStore.getState().pendingServerPatch === null, {
      label: "pendingServerPatch cleared after server ack",
    });
    expect(usePreferencesStore.getState().uiSkinId).toBe("minimal");
    expect(usePreferencesStore.getState().accentPreset).toBe("sage");
  });

  test("flushes pending edits immediately on pagehide", async () => {
    const sentPatches: UserPreferencesPatch[] = [];
    const client = createPreferencesTestClient({
      serverRecord: {
        preferences: cloneDefaultUserPreferences(),
        updatedAt: "2026-06-01T00:00:00.000Z",
      },
      updatedAtAfterPatch: "2026-06-01T01:00:00.000Z",
      sentPatches,
    });

    mounted = await renderWithApp(<PreferencesServerSyncBridge />, {
      container: harness.container,
      client,
    });

    await waitForCondition(
      () => usePreferencesStore.getState().updatedAt === "2026-06-01T00:00:00.000Z",
      { label: "bridge hydrated" },
    );

    await act(async () => {
      usePreferencesStore.getState().updatePreferences({ reader: { paper: "sepia" } });
      await Promise.resolve();
    });
    await act(async () => {
      harness.window.dispatchEvent(new harness.window.Event("pagehide"));
      await Promise.resolve();
    });

    await waitForCondition(() => sentPatches.length === 1, {
      label: "pagehide flushes pending patch immediately",
    });
    expect(sentPatches[0]?.reader?.paper).toBe("sepia");
  });

  test("passes real principalKey so switching whoami principal re-hydrates and pulls the new user's preferences", async () => {
    let prefsGetCalls = 0;
    const alicePrefs: UserPreferencesRecord = {
      preferences: mergeUserPreferences(cloneDefaultUserPreferences(), { library: { viewMode: "grid" } }),
      updatedAt: "2026-06-01T10:00:00.000Z",
    };
    const bobPrefs: UserPreferencesRecord = {
      preferences: mergeUserPreferences(cloneDefaultUserPreferences(), { library: { viewMode: "table" } }),
      updatedAt: "2026-06-02T10:00:00.000Z",
    };
    let currentUser: "alice" | "bob" = "alice";
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/v1/preferences")) {
        prefsGetCalls += 1;
        return Promise.resolve(
          new Response(JSON.stringify(currentUser === "alice" ? alicePrefs : bobPrefs), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }),
      );
    });

    const queryClient = (await import("../../../test-utils/render-with-app.tsx")).createTestQueryClient();
    const { inkadeQueryKeys } = await import("@inkade/sdk");
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      workspaceId: "ws_1",
      principalKind: "user",
      userId: "usr_alice",
      tokenId: null,
      tokenName: "Alice",
      scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
      visibleSpaces: [],
      effectiveSummary: {
        permission: "admin",
        allowedSpaceIds: "*",
        includeDescendants: true,
        tagAllowlist: null,
        allowedEntityTypes: null,
        allowedTrustTiers: null,
        denyHardDelete: false,
      },
      workspaceRole: "owner",
      workspaces: [],
    });

    mounted = await renderWithApp(<PreferencesServerSyncBridge />, {
      container: harness.container,
      client,
      queryClient,
    });

    await waitForCondition(
      () => usePreferencesStore.getState().preferences.library.viewMode === "grid",
      { label: "Alice preferences pulled" },
    );
    const getsAfterAlice = prefsGetCalls;

    // Switch identity to Bob without unmounting or manual invalidateQueries: principalKey change + local clear must re-hydrate & pull Bob's prefs
    currentUser = "bob";
    const { clearUserScopedLocalStorage } = await import("../../../lib/user-scoped-storage.ts");
    act(() => {
      clearUserScopedLocalStorage();
      expect(usePreferencesStore.getState().preferences.library.viewMode).toBe("list");
      expect(usePreferencesStore.getState().updatedAt).toBeNull();
      expect(harness!.window.localStorage.getItem("inkade:preferences:v1")).toBeNull();
      queryClient.setQueryData(inkadeQueryKeys.whoami(), {
        workspaceId: "ws_1",
        principalKind: "user",
        userId: "usr_bob",
        tokenId: null,
        tokenName: "Bob",
        scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
        visibleSpaces: [],
        effectiveSummary: {
          permission: "admin",
          allowedSpaceIds: "*",
          includeDescendants: true,
          tagAllowlist: null,
          allowedEntityTypes: null,
          allowedTrustTiers: null,
          denyHardDelete: false,
        },
        workspaceRole: "owner",
        workspaces: [],
      });
    });

    await waitForCondition(
      () => usePreferencesStore.getState().preferences.library.viewMode === "table" && prefsGetCalls > getsAfterAlice,
      { label: "Bob preferences hydrated after principalKey change" },
    );
  });
});

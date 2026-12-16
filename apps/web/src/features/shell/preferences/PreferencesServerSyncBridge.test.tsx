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
        appearance: { uiSkinId: "linear" },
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
    expect(usePreferencesStore.getState().uiSkinId).toBe("linear");

    await act(async () => {
      harness.window.dispatchEvent(new harness.window.Event("offline"));
      await Promise.resolve();
    });
    await act(async () => {
      usePreferencesStore.getState().setUiSkinId("minimal");
      await Promise.resolve();
    });
    expect(usePreferencesStore.getState().pendingServerPatch?.appearance?.uiSkinId).toBe("minimal");
    expect(sentPatches).toHaveLength(0);

    await act(async () => {
      harness.window.dispatchEvent(new harness.window.Event("online"));
      await Promise.resolve();
    });

    await waitForCondition(() => sentPatches.length === 1, {
      label: "offline patch flushed after online event",
    });
    expect(sentPatches[0]?.appearance?.uiSkinId).toBe("minimal");
    await waitForCondition(() => usePreferencesStore.getState().pendingServerPatch === null, {
      label: "pendingServerPatch cleared after server ack",
    });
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
});

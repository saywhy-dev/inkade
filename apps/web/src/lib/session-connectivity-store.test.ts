import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { installWebDomHarness, type WebDomHarness } from "../test-utils/dom-harness.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import {
  deriveConnectivityPhase,
  selectTopGlobalBanner,
  sessionConnectivityStore,
  type SessionConnectivitySignals,
  type SessionConnectivityState,
  useSessionConnectivity,
  useTopGlobalBanner,
} from "./session-connectivity-store.ts";

function makeSignals(
  overrides: Partial<SessionConnectivitySignals> = {},
): SessionConnectivitySignals {
  return {
    navigatorOnline: true,
    authOfflineFallback: false,
    serverUnreachable: false,
    realtimeState: "connected",
    realtimeAttempt: 0,
    syncAuthAction: null,
    syncPurgeError: null,
    quotaDegradedLevel: 0,
    pwaUpdate: {
      available: false,
      hasPendingOrDirty: false,
      dismissed: false,
      updating: false,
    },
    safariItp: {
      risk: false,
      hasPendingOutbox: false,
      dismissed: false,
    },
    domainMigration: null,
    protocolMismatch: { blocked: false, reason: null, totalCount: 0 },
    reauthModalOpen: false,
    ...overrides,
  };
}

function makeState(overrides: Partial<SessionConnectivitySignals> = {}): SessionConnectivityState {
  const signals = makeSignals(overrides);
  return { ...signals, phase: deriveConnectivityPhase(signals) };
}

describe("deriveConnectivityPhase", () => {
  it("resolves online when healthy", () => {
    expect(deriveConnectivityPhase(makeSignals())).toBe("online");
  });

  it("gives token_revoked highest precedence over every other failure signal", () => {
    const phase = deriveConnectivityPhase(
      makeSignals({
        navigatorOnline: false,
        authOfflineFallback: true,
        serverUnreachable: true,
        realtimeState: "fatal",
        syncAuthAction: { kind: "token_revoked", reason: "revoked" },
      }),
    );
    expect(phase).toBe("auth_revoked");
  });

  it("suppresses authOfflineFallback and realtime fatal when session_expired fires (3-banner avalanche repro)", () => {
    const state = makeState({
      navigatorOnline: true,
      authOfflineFallback: true,
      serverUnreachable: true,
      realtimeState: "fatal",
      realtimeAttempt: 4,
      syncAuthAction: { kind: "session_expired", reason: "401" },
      quotaDegradedLevel: 2,
      pwaUpdate: { available: true, hasPendingOrDirty: true, dismissed: false, updating: false },
      safariItp: { risk: true, hasPendingOutbox: true, dismissed: false },
      domainMigration: {
        previousOrigin: "https://old.example",
        nextOrigin: "https://new.example",
        ignored: false,
      },
    });
    expect(state.phase).toBe("auth_expired");
    expect(selectTopGlobalBanner(state)).toEqual({
      kind: "auth_expired",
      tone: "warning",
      reason: "401",
    });
  });

  it("resolves offline_local when authOfflineFallback is active or navigator is offline", () => {
    expect(
      deriveConnectivityPhase(
        makeSignals({ authOfflineFallback: true, realtimeState: "fatal", serverUnreachable: true }),
      ),
    ).toBe("offline_local");
    expect(
      deriveConnectivityPhase(
        makeSignals({ navigatorOnline: false, realtimeState: "reconnecting" }),
      ),
    ).toBe("offline_local");
  });

  it("resolves server_unreachable when browser is online but server is unreachable", () => {
    expect(
      deriveConnectivityPhase(
        makeSignals({
          navigatorOnline: true,
          authOfflineFallback: false,
          serverUnreachable: true,
          realtimeState: "reconnecting",
        }),
      ),
    ).toBe("server_unreachable");
  });

  it("falls back to auth_expired on realtime fatal only when no syncAuthAction or offline fallback exists", () => {
    expect(deriveConnectivityPhase(makeSignals({ realtimeState: "fatal" }))).toBe("auth_expired");
  });

  it("resolves reconnecting when SSE is reconnecting while online", () => {
    expect(
      deriveConnectivityPhase(makeSignals({ realtimeState: "reconnecting", realtimeAttempt: 3 })),
    ).toBe("reconnecting");
  });
});

describe("selectTopGlobalBanner strict priority arbitration", () => {
  it("enforces strict total ordering across all 9 banner classes", () => {
    const fullLoad: Partial<SessionConnectivitySignals> = {
      navigatorOnline: false,
      authOfflineFallback: true,
      serverUnreachable: true,
      realtimeState: "reconnecting",
      realtimeAttempt: 2,
      syncAuthAction: { kind: "token_revoked" },
      quotaDegradedLevel: 3,
      domainMigration: {
        previousOrigin: "https://a.local",
        nextOrigin: "https://b.local",
        ignored: false,
      },
      pwaUpdate: { available: true, hasPendingOrDirty: true, dismissed: false, updating: false },
      safariItp: { risk: true, hasPendingOutbox: true, dismissed: false },
    };

    expect(selectTopGlobalBanner(makeState(fullLoad))?.kind).toBe("auth_revoked");

    expect(
      selectTopGlobalBanner(makeState({ ...fullLoad, syncAuthAction: { kind: "session_expired" } }))
        ?.kind,
    ).toBe("auth_expired");

    expect(
      selectTopGlobalBanner(
        makeState({
          ...fullLoad,
          syncAuthAction: { kind: "session_expired" },
          protocolMismatch: { blocked: true, reason: "legacy_outbox_mutations", totalCount: 2 },
        }),
      )?.kind,
    ).toBe("auth_expired");

    expect(
      selectTopGlobalBanner(
        makeState({
          ...fullLoad,
          syncAuthAction: null,
          protocolMismatch: { blocked: true, reason: "legacy_outbox_mutations", totalCount: 2 },
        }),
      ),
    ).toEqual({
      kind: "protocol_mismatch",
      tone: "danger",
      reason: "legacy_outbox_mutations",
      totalCount: 2,
    });

    expect(
      selectTopGlobalBanner(makeState({ ...fullLoad, syncAuthAction: null }))?.kind,
    ).toBe("offline_local");

    expect(
      selectTopGlobalBanner(
        makeState({
          ...fullLoad,
          syncAuthAction: null,
          authOfflineFallback: false,
          navigatorOnline: true,
        }),
      )?.kind,
    ).toBe("server_unreachable");

    expect(
      selectTopGlobalBanner(
        makeState({
          ...fullLoad,
          syncAuthAction: null,
          authOfflineFallback: false,
          navigatorOnline: true,
          serverUnreachable: false,
        }),
      ),
    ).toEqual({ kind: "reconnecting", tone: "warning", attempt: 2 });

    expect(
      selectTopGlobalBanner(
        makeState({
          ...fullLoad,
          syncAuthAction: null,
          authOfflineFallback: false,
          navigatorOnline: true,
          serverUnreachable: false,
          realtimeState: "connected",
        }),
      ),
    ).toEqual({ kind: "quota_degraded", tone: "danger", level: 3 });

    expect(
      selectTopGlobalBanner(
        makeState({
          ...fullLoad,
          syncAuthAction: null,
          authOfflineFallback: false,
          navigatorOnline: true,
          serverUnreachable: false,
          realtimeState: "connected",
          quotaDegradedLevel: 0,
        }),
      ),
    ).toEqual({
      kind: "domain_migration",
      tone: "info",
      previousOrigin: "https://a.local",
      nextOrigin: "https://b.local",
    });

    expect(
      selectTopGlobalBanner(
        makeState({
          ...fullLoad,
          syncAuthAction: null,
          authOfflineFallback: false,
          navigatorOnline: true,
          serverUnreachable: false,
          realtimeState: "connected",
          quotaDegradedLevel: 0,
          domainMigration: {
            previousOrigin: "https://a.local",
            nextOrigin: "https://b.local",
            ignored: true,
          },
        }),
      ),
    ).toEqual({
      kind: "pwa_update",
      tone: "warning",
      hasPendingOrDirty: true,
      updating: false,
    });

    expect(
      selectTopGlobalBanner(
        makeState({
          ...fullLoad,
          syncAuthAction: null,
          authOfflineFallback: false,
          navigatorOnline: true,
          serverUnreachable: false,
          realtimeState: "connected",
          quotaDegradedLevel: 0,
          domainMigration: null,
          pwaUpdate: { available: true, hasPendingOrDirty: true, dismissed: true, updating: false },
        }),
      ),
    ).toEqual({ kind: "safari_itp", tone: "warning", hasPendingOutbox: true });

    expect(
      selectTopGlobalBanner(
        makeState({
          ...fullLoad,
          syncAuthAction: null,
          authOfflineFallback: false,
          navigatorOnline: true,
          serverUnreachable: false,
          realtimeState: "connected",
          quotaDegradedLevel: 0,
          domainMigration: null,
          pwaUpdate: { available: false, hasPendingOrDirty: false, dismissed: false, updating: false },
          safariItp: { risk: true, hasPendingOutbox: false, dismissed: true },
        }),
      ),
    ).toBeNull();
  });

  it("maps quota levels 1 and 2 to warning and clean pwa updates to info", () => {
    expect(selectTopGlobalBanner(makeState({ quotaDegradedLevel: 1 }))).toEqual({
      kind: "quota_degraded",
      tone: "warning",
      level: 1,
    });
    expect(
      selectTopGlobalBanner(
        makeState({
          pwaUpdate: { available: true, hasPendingOrDirty: false, dismissed: false, updating: true },
        }),
      ),
    ).toEqual({
      kind: "pwa_update",
      tone: "info",
      hasPendingOrDirty: false,
      updating: true,
    });
  });
});

describe("sessionConnectivityStore & React hooks", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    sessionConnectivityStore.resetForTests();
    harness?.cleanup();
    harness = null;
  });

  it("notifies subscribers only on real transitions and resets cleanly after relogin", () => {
    let calls = 0;
    const unsubscribe = sessionConnectivityStore.subscribe(() => {
      calls += 1;
    });

    sessionConnectivityStore.setNavigatorOnline(true);
    expect(calls).toBe(0);

    sessionConnectivityStore.setAuthOfflineFallback(true);
    sessionConnectivityStore.setRealtimeState("fatal", 3);
    sessionConnectivityStore.setSyncAuthAction({ kind: "session_expired" });
    sessionConnectivityStore.setServerUnreachable(true);
    sessionConnectivityStore.openReauthModal();

    expect(sessionConnectivityStore.getState().phase).toBe("auth_expired");
    expect(sessionConnectivityStore.getState().reauthModalOpen).toBe(true);
    expect(sessionConnectivityStore.getTopBanner()?.kind).toBe("auth_expired");
    expect(calls).toBe(5);

    sessionConnectivityStore.closeReauthModal();
    expect(sessionConnectivityStore.getState().reauthModalOpen).toBe(false);

    sessionConnectivityStore.openReauthModal();
    sessionConnectivityStore.resetAfterRelogin();
    const after = sessionConnectivityStore.getState();
    expect(after.phase).toBe("online");
    expect(after.syncAuthAction).toBeNull();
    expect(after.authOfflineFallback).toBe(false);
    expect(after.serverUnreachable).toBe(false);
    expect(after.realtimeState).toBe("connecting");
    expect(after.realtimeAttempt).toBe(0);
    expect(after.reauthModalOpen).toBe(false);
    expect(sessionConnectivityStore.getTopBanner()).toBeNull();

    unsubscribe();
  });

  it("updates reactive hooks useSessionConnectivity and useTopGlobalBanner in sync", async () => {
    harness = installWebDomHarness({ locale: "en-US" });

    function Probe() {
      const state = useSessionConnectivity();
      const banner = useTopGlobalBanner();
      return createElement("div", {
        "data-banner": banner?.kind ?? "none",
        "data-modal": String(state.reauthModalOpen),
        "data-phase": state.phase,
      });
    }

    const handle = await renderWithApp(createElement(Probe), { container: harness.container });
    try {
      const el = () => harness?.container.querySelector("[data-phase]");
      expect(el()?.getAttribute("data-phase")).toBe("online");
      expect(el()?.getAttribute("data-banner")).toBe("none");

      act(() => {
        sessionConnectivityStore.setQuotaDegradedLevel(2);
        sessionConnectivityStore.setPwaUpdate({ available: true });
      });
      expect(el()?.getAttribute("data-banner")).toBe("quota_degraded");

      act(() => {
        sessionConnectivityStore.setQuotaDegradedLevel(0);
      });
      expect(el()?.getAttribute("data-banner")).toBe("pwa_update");

      act(() => {
        sessionConnectivityStore.setSafariItp({ risk: true, hasPendingOutbox: true });
        sessionConnectivityStore.setDomainMigration({
          previousOrigin: "https://old.inkade",
          nextOrigin: "https://new.inkade",
          ignored: false,
        });
      });
      expect(el()?.getAttribute("data-banner")).toBe("domain_migration");

      act(() => {
        sessionConnectivityStore.setRealtimeState("connected");
        sessionConnectivityStore.setRealtimeState("reconnecting", 4);
      });
      expect(el()?.getAttribute("data-phase")).toBe("reconnecting");
      expect(el()?.getAttribute("data-banner")).toBe("reconnecting");
    } finally {
      await handle.unmount();
    }
  });
});

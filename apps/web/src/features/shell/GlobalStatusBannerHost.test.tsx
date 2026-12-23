import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { sessionConnectivityStore } from "../../lib/session-connectivity-store.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { GlobalStatusBannerHost } from "./GlobalStatusBannerHost.tsx";

function clickButton(container: Element, label: string): void {
  const buttons = [...container.querySelectorAll<HTMLButtonElement>("button")];
  const target = buttons.find((btn) => btn.textContent?.includes(label));
  if (!target) {
    throw new Error(`Expected button matching "${label}"`);
  }
  act(() => {
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function clickAriaButton(container: Element, ariaLabel: string): void {
  const target = container.querySelector<HTMLButtonElement>(`button[aria-label="${ariaLabel}"]`);
  if (!target) {
    throw new Error(`Expected button with aria-label="${ariaLabel}"`);
  }
  act(() => {
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("GlobalStatusBannerHost", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    sessionConnectivityStore.resetForTests();
    harness?.cleanup();
    harness = null;
  });

  it("renders nothing when healthy and online", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(<GlobalStatusBannerHost />, {
      container: harness.container,
    });
    try {
      expect(harness.container.querySelectorAll('[data-testid="global-status-banner"]').length).toBe(0);
    } finally {
      await handle.unmount();
    }
  });

  it("collapses simultaneous 401 + offlineFallback + fatal SSE + quota + PWA into exactly ONE auth_expired banner", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    act(() => {
      sessionConnectivityStore.setAuthOfflineFallback(true);
      sessionConnectivityStore.setRealtimeState("fatal", 2);
      sessionConnectivityStore.setSyncAuthAction({ kind: "session_expired", reason: "401" });
      sessionConnectivityStore.setQuotaDegradedLevel(2);
      sessionConnectivityStore.setPwaUpdate({ available: true, hasPendingOrDirty: true });
    });

    const handle = await renderWithApp(
      <GlobalStatusBannerHost
        renderReauthContent={({ close }) => (
          <button
            data-testid="mock-reauth-complete"
            onClick={() => {
              sessionConnectivityStore.resetAfterRelogin();
              close();
            }}
            type="button"
          >
            Complete Sign In
          </button>
        )}
      />,
      { container: harness.container },
    );

    try {
      const banners = harness.container.querySelectorAll('[data-testid="global-status-banner"]');
      expect(banners.length).toBe(1);
      expect(banners[0]?.getAttribute("data-banner-kind")).toBe("auth_expired");
      expect(banners[0]?.getAttribute("role")).toBe("status");
      expect(banners[0]?.className).toContain("min-h-9");
      expect(banners[0]?.textContent).toContain("Session expired");

      clickButton(harness.container, "Sign in & resume");

      const docBody = harness.document.body;
      const modal = await waitForCondition(
        () => docBody.querySelector('[data-testid="reauth-modal-dialog"]'),
        { label: "in-place reauth modal" },
      );
      expect(modal.textContent).toContain("Sign in to resume sync");

      clickButton(modal, "Complete Sign In");
      expect(sessionConnectivityStore.getState().reauthModalOpen).toBe(false);
      expect(sessionConnectivityStore.getState().syncAuthAction).toBeNull();
      // After relogin clears auth_expired & offline fallback, quota_degraded becomes the single top banner.
      const nextBanners = harness.container.querySelectorAll('[data-testid="global-status-banner"]');
      expect(nextBanners.length).toBe(1);
      expect(nextBanners[0]?.getAttribute("data-banner-kind")).toBe("quota_degraded");
    } finally {
      await handle.unmount();
    }
  });

  it("renders auth_revoked as danger alert and invokes escape export callback", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let exportCalls = 0;
    act(() => {
      sessionConnectivityStore.setSyncAuthAction({ kind: "token_revoked" });
    });

    const handle = await renderWithApp(
      <GlobalStatusBannerHost
        onExportEscapeZip={() => {
          exportCalls += 1;
        }}
      />,
      { container: harness.container },
    );

    try {
      const banner = harness.container.querySelector('[data-testid="global-status-banner"]');
      expect(banner?.getAttribute("data-banner-kind")).toBe("auth_revoked");
      expect(banner?.getAttribute("data-tone")).toBe("danger");
      expect(banner?.getAttribute("role")).toBe("alert");
      expect(banner?.textContent).toContain("Access revoked");

      clickButton(harness.container, "Export escape");
      expect(exportCalls).toBe(1);
    } finally {
      await handle.unmount();
    }
  });

  it("suppresses offline_local, server_unreachable, reconnecting, and sync_degraded banners (converged to SyncStatusPill)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(<GlobalStatusBannerHost />, {
      container: harness.container,
    });

    try {
      act(() => {
        sessionConnectivityStore.setAuthOfflineFallback(true);
      });
      expect(harness.container.querySelector('[data-testid="global-status-banner"]')).toBeNull();

      act(() => {
        sessionConnectivityStore.setAuthOfflineFallback(false);
        sessionConnectivityStore.setServerUnreachable(true);
      });
      expect(harness.container.querySelector('[data-testid="global-status-banner"]')).toBeNull();

      act(() => {
        sessionConnectivityStore.setServerUnreachable(false);
        sessionConnectivityStore.setRealtimeState("reconnecting", 5);
      });
      expect(harness.container.querySelector('[data-testid="global-status-banner"]')).toBeNull();

      act(() => {
        sessionConnectivityStore.setRealtimeState("connected", 0);
        sessionConnectivityStore.setSyncRuntimeDegraded({
          kind: "opfs_locked",
          message: "locked by another tab",
        });
      });
      expect(harness.container.querySelector('[data-testid="global-status-banner"]')).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("steps through domain_migration, pwa_update, safari_itp, and quota dismissal cleanly", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let migrated = 0;
    let pwaUpdated = 0;
    let safariDismissed = 0;
    let settingsOpened = 0;

    act(() => {
      sessionConnectivityStore.setQuotaDegradedLevel(1);
      sessionConnectivityStore.setDomainMigration({
        previousOrigin: "https://old.local",
        nextOrigin: "https://new.local",
        ignored: false,
      });
      sessionConnectivityStore.setPwaUpdate({ available: true, hasPendingOrDirty: false });
      sessionConnectivityStore.setSafariItp({ risk: true, hasPendingOutbox: true });
    });

    const handle = await renderWithApp(
      <GlobalStatusBannerHost
        onApplyPwaUpdate={() => {
          pwaUpdated += 1;
        }}
        onDismissSafariItp={() => {
          safariDismissed += 1;
        }}
        onExportEscapeZip={() => undefined}
        onMigrateDomain={() => {
          migrated += 1;
        }}
        onOpenSyncSettings={() => {
          settingsOpened += 1;
        }}
      />,
      { container: harness.container },
    );

    try {
      expect(harness.container.querySelector('[data-banner-kind="quota_degraded"]')).not.toBeNull();
      clickButton(harness.container, "Open Sync Settings");
      expect(settingsOpened).toBe(1);
      clickAriaButton(harness.container, "Dismiss storage warning");

      const migration = harness.container.querySelector('[data-banner-kind="domain_migration"]');
      expect(migration?.textContent).toContain("https://old.local");
      clickButton(harness.container, "Migrate offline queue");
      expect(migrated).toBe(1);
      clickButton(harness.container, "Ignore");

      const pwa = harness.container.querySelector('[data-banner-kind="pwa_update"]');
      expect(pwa?.textContent).toContain("App update ready");
      clickButton(harness.container, "Update safely");
      expect(pwaUpdated).toBe(1);
      clickButton(harness.container, "Later");

      const itp = harness.container.querySelector('[data-banner-kind="safari_itp"]');
      expect(itp?.textContent).toContain("Safari 7-day");
      clickAriaButton(harness.container, "Dismiss Safari notice");
      expect(safariDismissed).toBe(1);

      act(() => {
        sessionConnectivityStore.setProtocolMismatch({
          blocked: true,
          reason: "legacy_outbox_mutations",
          totalCount: 3,
        });
      });
      const mismatchBanner = harness.container.querySelector('[data-banner-kind="protocol_mismatch"]');
      expect(mismatchBanner?.getAttribute("data-tone")).toBe("danger");
      expect(mismatchBanner?.textContent).toContain("Legacy pending edits");
      expect(mismatchBanner?.textContent).not.toContain("legacy_outbox_mutations");
      act(() => {
        sessionConnectivityStore.setProtocolMismatch({ blocked: false, reason: null, totalCount: 0 });
      });

      expect(harness.container.querySelectorAll('[data-testid="global-status-banner"]').length).toBe(0);
    } finally {
      await handle.unmount();
    }
  });
});

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { enUS } from "@inkade/i18n";
import type { OfflineBannerViewModel } from "../../lib/view-models.ts";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";

let TabsStatusBanners: typeof import("./TabsStatusBanners.tsx").TabsStatusBanners;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  ({ TabsStatusBanners } = await import("./TabsStatusBanners.tsx"));
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

const OFFLINE_BANNER: OfflineBannerViewModel = {
  tone: "warning",
  icon: "offline",
  messageKey: "mobile.offline.bannerOffline",
  showManageDeadLetter: false,
  showSyncNow: false,
};

const ATTENTION = { waiting: 1, failed: 1, total: 2 } as const;

describe("TabsStatusBanners MobileBanner Budget=1 arbitration", () => {
  test("renders only the protocol mismatch banner above offline, conflict, and thread alerts", async () => {
    const screen = await renderMobileScreen(
      <TabsStatusBanners
        topInset={0}
        protocolMismatchBlocked
        offlineBanner={OFFLINE_BANNER}
        showConflictOnlyBanner
        conflictCount={2}
        threadAttention={ATTENTION}
      />,
    );
    activeScreen = screen;

    expect(screen.getByTestId("tabs-protocol-mismatch-banner")).toBeTruthy();
    expect(screen.queryByTestId("tabs-offline-banner")).toBeNull();
    expect(screen.queryByTestId("tabs-conflict-banner")).toBeNull();
    expect(screen.queryByTestId("tabs-thread-alert-banner")).toBeNull();
    expect(screen.container.querySelectorAll('[role="alert"]')).toHaveLength(1);

    await screen.press(screen.getByTestId("tabs-protocol-mismatch-settings-btn"));
    expect(screen.routerCalls).toContainEqual({
      method: "push",
      target: "/settings/sync",
    });
  });

  test("arbitrates offline > conflict > thread alert and routes each action canonically", async () => {
    const offlineScreen = await renderMobileScreen(
      <TabsStatusBanners
        topInset={0}
        offlineBanner={OFFLINE_BANNER}
        showConflictOnlyBanner
        conflictCount={2}
        threadAttention={ATTENTION}
      />,
    );
    activeScreen = offlineScreen;
    expect(offlineScreen.getByTestId("tabs-offline-banner")).toBeTruthy();
    expect(offlineScreen.queryByTestId("tabs-conflict-banner")).toBeNull();
    expect(offlineScreen.queryByTestId("tabs-thread-alert-banner")).toBeNull();
    expect(offlineScreen.container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    await offlineScreen.unmount();
    activeScreen = null;

    const conflictScreen = await renderMobileScreen(
      <TabsStatusBanners
        topInset={0}
        offlineBanner={null}
        showConflictOnlyBanner
        conflictCount={2}
        threadAttention={ATTENTION}
      />,
    );
    activeScreen = conflictScreen;
    expect(conflictScreen.getByTestId("tabs-conflict-banner")).toBeTruthy();
    expect(conflictScreen.queryByTestId("tabs-thread-alert-banner")).toBeNull();
    await conflictScreen.press(conflictScreen.getByTestId("tabs-conflict-banner-btn"));
    expect(conflictScreen.routerCalls).toContainEqual({
      method: "push",
      target: "/settings/conflicts",
    });
    await conflictScreen.unmount();
    activeScreen = null;

    const threadScreen = await renderMobileScreen(
      <TabsStatusBanners
        topInset={0}
        offlineBanner={null}
        showConflictOnlyBanner={false}
        conflictCount={0}
        threadAttention={ATTENTION}
      />,
    );
    activeScreen = threadScreen;
    const threadBanner = threadScreen.getByTestId("tabs-thread-alert-banner");
    expect(threadBanner.textContent).toContain("1 waiting");
    expect(threadBanner.textContent).toContain("1 failed");
    await threadScreen.press(threadScreen.getByTestId("tabs-thread-alert-btn"));
    expect(threadScreen.routerCalls).toContainEqual({
      method: "dismissTo",
      target: "/(tabs)/inbox",
    });
  });

  test("healthy sync renders only a quiet green dot with zero alert banners", async () => {
    const screen = await renderMobileScreen(
      <TabsStatusBanners
        topInset={0}
        offlineBanner={null}
        showConflictOnlyBanner={false}
        conflictCount={0}
        threadAttention={{ waiting: 0, failed: 0, total: 0 }}
      />,
    );
    activeScreen = screen;

    expect(screen.getByTestId("tabs-sync-healthy-dot")).toBeTruthy();
    expect(screen.container.querySelectorAll('[role="alert"]')).toHaveLength(0);
    expect(screen.queryByTestId("tabs-thread-alert-banner")).toBeNull();
    expect(enUS.mobile.common.synced.trim().length).toBeGreaterThan(0);
  });

  test("ordinary waiting approvals (zero failures) do not stack a top alert banner", async () => {
    const screen = await renderMobileScreen(
      <TabsStatusBanners
        topInset={0}
        offlineBanner={null}
        showConflictOnlyBanner={false}
        conflictCount={0}
        threadAttention={{ waiting: 2, failed: 0, total: 2 }}
      />,
    );
    activeScreen = screen;

    expect(screen.queryByTestId("tabs-thread-alert-banner")).toBeNull();
    expect(screen.container.querySelectorAll('[role="alert"]')).toHaveLength(0);
  });
});

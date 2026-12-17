import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asProjectId,
  asSpaceId,
  asThreadBindingId,
  type AdeThreadBinding,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import { createMobileSeedState, SEED_FIXED_ISO } from "../../test-utils/rn-mock-fixtures.ts";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";

let NativeThreadsScreen: React.ComponentType;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  NativeThreadsScreen = (await import("../../../app/threads.tsx")).default;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

function makeBinding(overrides: Partial<AdeThreadBinding> & Pick<AdeThreadBinding, "id">): AdeThreadBinding {
  const base = createMobileSeedState().threadBindings[0]!;
  return {
    ...base,
    ...overrides,
    lastSyncedAt: SEED_FIXED_ISO,
  };
}

describe("Threads steering, retry, and archive actions", () => {
  test("sends steering instructions with queued and interrupt modes through the SDK", async () => {
    const binding = makeBinding({
      id: asThreadBindingId("thr_steer_1"),
      title: "Steer release verification",
      status: "running",
      pendingApproval: null,
    });
    const screen = await renderMobileScreen(<NativeThreadsScreen />, {
      seedData: { threadBindings: [binding] },
    });
    activeScreen = screen;

    const card = await screen.waitFor(() => screen.queryByTestId("thread-card-thr_steer_1"));
    await screen.press(card);
    await screen.waitFor(() => screen.queryByTestId("thread-steering-composer"));
    await screen.changeText(
      screen.getByPlaceholder(enUS.mobile.threads.steerPlaceholder),
      "Focus on the quick sync parity path",
    );
    await screen.press(screen.getByTestId("thread-steer-mode-interrupt"));
    await screen.press(screen.getByTestId("thread-steer-submit-btn"));

    await screen.waitFor(() => screen.queryByText(enUS.mobile.threads.steerSuccess));
    const steerRequest = screen.requests.find(
      (request) => request.path === "/api/v1/thread-bindings/thr_steer_1/steer",
    );
    expect(steerRequest).toBeTruthy();
    expect((steerRequest?.body as { readonly text?: string }).text).toBe(
      "Focus on the quick sync parity path",
    );
    expect((steerRequest?.body as { readonly mode?: string }).mode).toBe("interrupt");
  });

  test("retries failed bindings as queued and archives them with status updates", async () => {
    const binding = makeBinding({
      id: asThreadBindingId("thr_failed_threads_1"),
      title: "Failed release run",
      status: "failed",
      pendingApproval: null,
      lastSummary: "Network timeout",
    });
    const screen = await renderMobileScreen(<NativeThreadsScreen />, {
      seedData: { threadBindings: [binding] },
    });
    activeScreen = screen;

    const card = await screen.waitFor(() =>
      screen.queryByTestId("thread-card-thr_failed_threads_1"),
    );
    await screen.press(card);
    await screen.waitFor(() => screen.queryByTestId("thread-retry-btn"));
    await screen.press(screen.getByTestId("thread-retry-btn"));
    await screen.waitFor(() => screen.queryByText(enUS.mobile.threads.retrySuccess));

    const retryRequest = screen.requests.find(
      (request) =>
        request.method === "PATCH" &&
        request.path === "/api/v1/thread-bindings/thr_failed_threads_1",
    );
    expect(JSON.stringify(retryRequest?.body)).toContain('"status":"queued"');

    await screen.press(screen.getByTestId("thread-archive-btn"));
    await screen.waitFor(() => screen.queryByText(enUS.mobile.threads.archivedToast));
    const statuses = screen.requests
      .filter(
        (request) =>
          request.method === "PATCH" &&
          request.path === "/api/v1/thread-bindings/thr_failed_threads_1",
      )
      .map((request) => (request.body as { readonly status?: string }).status);
    expect(statuses).toContain("queued");
    expect(statuses).toContain("archived");
  });

  test("routes project and space thread targets through the canonical W1 route builders", async () => {
    const projectBinding = makeBinding({
      id: asThreadBindingId("thr_project_target_1"),
      title: "Project target thread",
      status: "running",
      target: { entityType: "project", entityId: asProjectId("prj_thread_1") },
      targetTitle: "Mobile Redesign",
      pendingApproval: null,
    });
    const spaceBinding = makeBinding({
      id: asThreadBindingId("thr_space_target_1"),
      title: "Space target thread",
      status: "running",
      target: { entityType: "space", entityId: asSpaceId("spc_thread_1") },
      targetTitle: "Research",
      pendingApproval: null,
    });
    const screen = await renderMobileScreen(<NativeThreadsScreen />, {
      seedData: { threadBindings: [projectBinding, spaceBinding] },
    });
    activeScreen = screen;

    await screen.press(
      await screen.waitFor(() => screen.queryByTestId("thread-card-thr_project_target_1")),
    );
    await screen.press(
      await screen.waitFor(() => screen.queryByTestId("thread-open-linked-doc-btn")),
    );
    expect(screen.routerCalls).toContainEqual({
      method: "push",
      target: "/project/prj_thread_1",
    });

    await screen.press(screen.getByTestId("thread-card-thr_space_target_1"));
    await screen.press(
      await screen.waitFor(() => screen.queryByTestId("thread-open-linked-doc-btn")),
    );
    expect(screen.routerCalls).toContainEqual({
      method: "push",
      target: "/space/spc_thread_1",
    });
  });
});

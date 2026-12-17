import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import React, { useMemo } from "react";
import {
  asApiTokenId,
  asApprovalId,
  asProjectId,
  asSpaceId,
  asThreadBindingId,
  asUserId,
  type AdeThreadBinding,
  type ThreadTokenScopeSummary,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import { InkadeClient, type FetchLike } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import {
  createMockInkadeFetch,
  createMobileSeedState,
  type MobileScreenSeedData,
} from "../../test-utils/rn-mock-client.ts";
import { SEED_FIXED_ISO } from "../../test-utils/rn-mock-fixtures.ts";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";

let NativeThreadsScreen: React.ComponentType;
let activeScreen: RenderedMobileScreen | null = null;

function ThreadsWithCustomWhoami({
  seedData,
  onWhoamiRequest,
  onMutationPath,
}: {
  readonly seedData: MobileScreenSeedData;
  readonly onWhoamiRequest: () => Promise<Response>;
  readonly onMutationPath: (path: string) => void;
}): React.ReactElement {
  const customState = useMemo(() => createMobileSeedState(seedData), [seedData]);
  const customClient = useMemo(() => {
    const baseFetch = createMockInkadeFetch(customState);
    const customFetch: FetchLike = (input, init) => {
      const rawUrl =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const parsedUrl = new URL(rawUrl);
      if (parsedUrl.pathname === "/api/v1/whoami") {
        onMutationPath(parsedUrl.pathname);
        return onWhoamiRequest();
      }
      onMutationPath(parsedUrl.pathname);
      return baseFetch(input, init);
    };
    return new InkadeClient({
      baseUrl: "https://mock.inkade.test",
      token: "tok_mobile_test",
      preferJsonAttachmentUpload: true,
      fetch: customFetch,
    });
  }, [customState, onMutationPath, onWhoamiRequest]);

  return (
    <InkadeSdkProvider client={customClient}>
      <NativeThreadsScreen />
    </InkadeSdkProvider>
  );
}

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
        request.method === "POST" &&
        request.path === "/api/v1/thread-bindings/thr_failed_threads_1/retry",
    );
    expect(retryRequest).toBeTruthy();

    await screen.press(screen.getByTestId("thread-archive-btn"));
    await screen.waitFor(() => screen.queryByText(enUS.mobile.threads.archivedToast));
    const archiveRequest = screen.requests.find(
      (request) =>
        request.method === "POST" &&
        request.path === "/api/v1/thread-bindings/thr_failed_threads_1/archive",
    );
    expect(archiveRequest).toBeTruthy();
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

  test("Workspace Owner never projects human whoami onto thread-scope-shield-pill when tokenScopeSummary is read_only or null", async () => {
    const baseSeed = createMobileSeedState();
    const ownerWhoami = {
      ...baseSeed.whoami,
      principalKind: "user" as const,
      userId: asUserId("usr_owner"),
      workspaceRole: "owner" as const,
      scope: {
        permission: "admin" as const,
        spaceIds: "*" as const,
        includeDescendants: true,
        denyHardDelete: false,
      },
      effectiveSummary: {
        ...baseSeed.whoami.effectiveSummary,
        permission: "admin" as const,
        allowedSpaceIds: "*" as const,
        denyHardDelete: false,
      },
    };
    const readOnlySummary: ThreadTokenScopeSummary = {
      permission: "read",
      readOnly: true,
      allSpaces: true,
      spaceCount: null,
      includeDescendants: true,
      tagAllowlistCount: null,
      allowedEntityTypes: null,
      allowedTrustTiers: null,
      denyHardDelete: true,
      allowGovernanceMutation: false,
    };

    const roBinding = makeBinding({
      id: asThreadBindingId("thr_owner_ro"),
      title: "Read-Only External Binding",
      status: "waiting_input",
      tokenScopeSummary: readOnlySummary,
      pendingApproval: {
        id: asApprovalId("apr_owner_ro"),
        action: "Summarize notes",
        risk: "low",
        decision: null,
        decidedAt: null,
      },
    });
    const screen1 = await renderMobileScreen(<NativeThreadsScreen />, {
      seedData: { whoami: ownerWhoami, threadBindings: [roBinding] },
    });
    activeScreen = screen1;
    await screen1.press(
      await screen1.waitFor(() => screen1.queryByTestId("thread-card-thr_owner_ro")),
    );
    const pill = await screen1.waitFor(() => screen1.queryByTestId("thread-scope-shield-pill"));
    expect(pill.textContent).toContain(enUS.mobile.threads.scopeReadOnly);
    expect(pill.textContent).not.toContain(enUS.mobile.threads.scopeWritable);
    expect(screen1.getByTestId("thread-approve-apply-btn").getAttribute("aria-disabled")).not.toBe("true");
    expect(screen1.getByTestId("thread-reject-approval-btn").getAttribute("aria-disabled")).not.toBe("true");
    await screen1.unmount();
    activeScreen = null;

    const nullBinding = makeBinding({
      id: asThreadBindingId("thr_owner_null"),
      title: "Unattributed External Binding",
      status: "running",
      tokenScopeSummary: null,
      pendingApproval: null,
    });
    const screen2 = await renderMobileScreen(<NativeThreadsScreen />, {
      seedData: { whoami: ownerWhoami, threadBindings: [nullBinding] },
    });
    activeScreen = screen2;
    await screen2.press(
      await screen2.waitFor(() => screen2.queryByTestId("thread-card-thr_owner_null")),
    );
    await screen2.waitFor(() => screen2.queryByTestId("thread-steering-composer"));
    expect(screen2.queryByTestId("thread-scope-shield-pill")).toBeNull();
  });

  test("viewer user, read token, and append token enforce isOperatorReadOnly and disable approve, reject, steer, retry, and archive", async () => {
    const baseSeed = createMobileSeedState();
    const writableSummary: ThreadTokenScopeSummary = {
      permission: "write",
      readOnly: false,
      allSpaces: true,
      spaceCount: null,
      includeDescendants: true,
      tagAllowlistCount: null,
      allowedEntityTypes: null,
      allowedTrustTiers: null,
      denyHardDelete: false,
      allowGovernanceMutation: false,
    };

    const operators = [
      {
        ...baseSeed.whoami,
        principalKind: "user" as const,
        userId: asUserId("usr_viewer_m"),
        workspaceRole: "viewer" as const,
        scope: { permission: "read" as const, spaceIds: "*" as const, includeDescendants: true, denyHardDelete: true },
        effectiveSummary: { ...baseSeed.whoami.effectiveSummary, permission: "read" as const, allowedSpaceIds: "*" as const, denyHardDelete: true },
      },
      {
        ...baseSeed.whoami,
        principalKind: "token" as const,
        userId: null,
        tokenId: asApiTokenId("tok_read_m"),
        scope: { permission: "read" as const, spaceIds: "*" as const, includeDescendants: true, denyHardDelete: true },
        effectiveSummary: { ...baseSeed.whoami.effectiveSummary, permission: "read" as const, allowedSpaceIds: "*" as const, denyHardDelete: true },
      },
      {
        ...baseSeed.whoami,
        principalKind: "token" as const,
        userId: null,
        tokenId: asApiTokenId("tok_append_m"),
        scope: { permission: "append" as const, spaceIds: "*" as const, includeDescendants: true, denyHardDelete: true },
        effectiveSummary: { ...baseSeed.whoami.effectiveSummary, permission: "append" as const, allowedSpaceIds: "*" as const, denyHardDelete: true },
      },
    ];

    for (const whoami of operators) {
      const pendingBinding = makeBinding({
        id: asThreadBindingId("thr_op_ro_pending"),
        title: "Pending Approval",
        status: "waiting_input",
        tokenScopeSummary: writableSummary,
        pendingApproval: {
          id: asApprovalId("apr_op_ro"),
          action: "Apply edit",
          risk: "medium",
          decision: null,
          decidedAt: null,
        },
      });
      const runningBinding = makeBinding({
        id: asThreadBindingId("thr_op_ro_run"),
        title: "Running Binding",
        status: "running",
        tokenScopeSummary: writableSummary,
        pendingApproval: null,
      });
      const failedBinding = makeBinding({
        id: asThreadBindingId("thr_op_ro_fail"),
        title: "Failed Binding",
        status: "failed",
        tokenScopeSummary: writableSummary,
        pendingApproval: null,
      });

      const screenPending = await renderMobileScreen(<NativeThreadsScreen />, {
        seedData: { whoami, threadBindings: [pendingBinding] },
      });
      activeScreen = screenPending;
      await screenPending.press(
        await screenPending.waitFor(() => screenPending.queryByTestId("thread-card-thr_op_ro_pending")),
      );
      const approveBtn = await screenPending.waitFor(() =>
        screenPending.queryByTestId("thread-approve-apply-btn"),
      );
      const rejectBtn = screenPending.getByTestId("thread-reject-approval-btn");
      expect(approveBtn.getAttribute("aria-disabled")).toBe("true");
      expect(rejectBtn.getAttribute("aria-disabled")).toBe("true");
      await screenPending.press(approveBtn);
      await screenPending.press(rejectBtn);
      expect(screenPending.requests.some((r) => r.path.includes("/approve"))).toBe(false);
      await screenPending.unmount();
      activeScreen = null;

      const screenRun = await renderMobileScreen(<NativeThreadsScreen />, {
        seedData: { whoami, threadBindings: [runningBinding] },
      });
      activeScreen = screenRun;
      await screenRun.press(
        await screenRun.waitFor(() => screenRun.queryByTestId("thread-card-thr_op_ro_run")),
      );
      await screenRun.waitFor(() => screenRun.queryByTestId("thread-steering-composer"));
      const steerInput = screenRun.getByTestId("thread-steer-input") as HTMLInputElement;
      const steerBtn = screenRun.getByTestId("thread-steer-submit-btn");
      expect(steerInput.disabled).toBe(true);
      expect(steerBtn.getAttribute("aria-disabled")).toBe("true");
      await screenRun.press(steerBtn);
      expect(screenRun.requests.some((r) => r.path.includes("/steer"))).toBe(false);
      await screenRun.unmount();
      activeScreen = null;

      const screenFail = await renderMobileScreen(<NativeThreadsScreen />, {
        seedData: { whoami, threadBindings: [failedBinding] },
      });
      activeScreen = screenFail;
      await screenFail.press(
        await screenFail.waitFor(() => screenFail.queryByTestId("thread-card-thr_op_ro_fail")),
      );
      const retryBtn = await screenFail.waitFor(() => screenFail.queryByTestId("thread-retry-btn"));
      const archiveBtn = screenFail.getByTestId("thread-archive-btn");
      expect(retryBtn.getAttribute("aria-disabled")).toBe("true");
      expect(archiveBtn.getAttribute("aria-disabled")).toBe("true");
      await screenFail.press(retryBtn);
      await screenFail.press(archiveBtn);
      expect(
        screenFail.requests.some((r) => r.path.includes("/retry") || r.path.includes("/archive")),
      ).toBe(false);
      await screenFail.unmount();
      activeScreen = null;
    }
  });

  test("stays strictly fail-closed (isOperatorReadOnly=true) while online live whoamiQuery is isPending or isError even with cached writable owner", async () => {
    const baseSeed = createMobileSeedState();
    const ownerWhoami = {
      ...baseSeed.whoami,
      principalKind: "user" as const,
      userId: asUserId("usr_cached_owner"),
      workspaceRole: "owner" as const,
      scope: {
        permission: "admin" as const,
        spaceIds: "*" as const,
        includeDescendants: true,
        denyHardDelete: false,
      },
      effectiveSummary: {
        ...baseSeed.whoami.effectiveSummary,
        permission: "admin" as const,
        allowedSpaceIds: "*" as const,
        denyHardDelete: false,
      },
    };
    const pendingBinding = makeBinding({
      id: asThreadBindingId("thr_live_gate_pending"),
      title: "Pending Approval Live Gate",
      status: "waiting_input",
      pendingApproval: {
        id: asApprovalId("apr_live_gate"),
        action: "Apply risky edit",
        risk: "high",
        decision: null,
        decidedAt: null,
      },
    });
    const runningBinding = makeBinding({
      id: asThreadBindingId("thr_live_gate_running"),
      title: "Running Live Gate",
      status: "running",
      pendingApproval: null,
    });
    const failedBinding = makeBinding({
      id: asThreadBindingId("thr_live_gate_failed"),
      title: "Failed Live Gate",
      status: "failed",
      pendingApproval: null,
    });

    // 1. Live whoamiQuery isPending -> buttons stay disabled despite cached writable owner; once resolved, unlock.
    const whoamiDeferred: { resolve: ((res: Response) => void) | null } = { resolve: null };
    const pendingWhoamiSeed: MobileScreenSeedData = {
      whoami: ownerWhoami,
      threadBindings: [pendingBinding, runningBinding, failedBinding],
    };
    const pendingPaths: string[] = [];
    const screenPending = await renderMobileScreen(
      <ThreadsWithCustomWhoami
        seedData={pendingWhoamiSeed}
        onWhoamiRequest={() =>
          new Promise<Response>((resolve) => {
            whoamiDeferred.resolve = resolve;
          })
        }
        onMutationPath={(path) => pendingPaths.push(path)}
      />,
      { seedData: pendingWhoamiSeed, isOnline: true },
    );
    activeScreen = screenPending;

    try {
      // Check running binding steer controls disabled while whoami isPending
      await screenPending.press(
        await screenPending.waitFor(() => screenPending.queryByTestId("thread-card-thr_live_gate_running")),
      );
      await screenPending.waitFor(() => screenPending.queryByTestId("thread-steering-composer"));
      expect((screenPending.getByTestId("thread-steer-input") as HTMLInputElement).disabled).toBe(true);
      expect(screenPending.getByTestId("thread-steer-submit-btn").getAttribute("aria-disabled")).toBe("true");
      await screenPending.press(screenPending.getByTestId("thread-steer-submit-btn"));

      // Check failed binding retry/archive disabled while whoami isPending
      await screenPending.press(screenPending.getByTestId("thread-card-thr_live_gate_failed"));
      const retryWhilePending = await screenPending.waitFor(() =>
        screenPending.queryByTestId("thread-retry-btn"),
      );
      const archiveWhilePending = screenPending.getByTestId("thread-archive-btn");
      expect(retryWhilePending.getAttribute("aria-disabled")).toBe("true");
      expect(archiveWhilePending.getAttribute("aria-disabled")).toBe("true");
      await screenPending.press(retryWhilePending);
      await screenPending.press(archiveWhilePending);

      // Check pending approval approve/reject disabled while whoami isPending
      await screenPending.press(screenPending.getByTestId("thread-card-thr_live_gate_pending"));
      const approveWhilePending = await screenPending.waitFor(() =>
        screenPending.queryByTestId("thread-approve-apply-btn"),
      );
      const rejectWhilePending = screenPending.getByTestId("thread-reject-approval-btn");
      expect(approveWhilePending.getAttribute("aria-disabled")).toBe("true");
      expect(rejectWhilePending.getAttribute("aria-disabled")).toBe("true");
      await screenPending.press(approveWhilePending);
      await screenPending.press(rejectWhilePending);

      expect(
        pendingPaths.some(
          (p) => p.includes("/approve") || p.includes("/steer") || p.includes("/retry") || p.includes("/archive"),
        ),
      ).toBe(false);

      // Resolve live whoami with owner -> controls unlock
      whoamiDeferred.resolve?.(
        new Response(JSON.stringify(ownerWhoami), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      await screenPending.waitFor(
        () =>
          screenPending.getByTestId("thread-approve-apply-btn").getAttribute("aria-disabled") !== "true",
      );
    } finally {
      whoamiDeferred.resolve?.(
        new Response(JSON.stringify(ownerWhoami), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      await screenPending.unmount();
      activeScreen = null;
    }

    // 2. Live whoamiQuery isError (401 and 500) -> stays strictly fail-closed and blocks all write actions.
    for (const statusCode of [401, 500] as const) {
      const errSeed: MobileScreenSeedData = {
        whoami: ownerWhoami,
        threadBindings: [pendingBinding, runningBinding, failedBinding],
      };
      const errPaths: string[] = [];
      let whoamiCalls = 0;
      const screenErr = await renderMobileScreen(
        <ThreadsWithCustomWhoami
          seedData={errSeed}
          onWhoamiRequest={() => {
            whoamiCalls += 1;
            return Promise.resolve(
              new Response(
                JSON.stringify({ error: { code: statusCode === 401 ? "UNAUTHORIZED" : "INTERNAL_ERROR", message: "Whoami failed" } }),
                { status: statusCode, headers: { "content-type": "application/json" } },
              ),
            );
          }}
          onMutationPath={(path) => errPaths.push(path)}
        />,
        { seedData: errSeed, isOnline: true },
      );
      activeScreen = screenErr;

      await screenErr.press(
        await screenErr.waitFor(() => screenErr.queryByTestId("thread-card-thr_live_gate_pending")),
      );
      await screenErr.waitFor(() => whoamiCalls >= 1);
      const approveErr = await screenErr.waitFor(() =>
        screenErr.queryByTestId("thread-approve-apply-btn"),
      );
      const rejectErr = screenErr.getByTestId("thread-reject-approval-btn");
      expect(approveErr.getAttribute("aria-disabled")).toBe("true");
      expect(rejectErr.getAttribute("aria-disabled")).toBe("true");
      await screenErr.press(approveErr);
      await screenErr.press(rejectErr);

      await screenErr.press(screenErr.getByTestId("thread-card-thr_live_gate_running"));
      await screenErr.waitFor(() => screenErr.queryByTestId("thread-steering-composer"));
      expect((screenErr.getByTestId("thread-steer-input") as HTMLInputElement).disabled).toBe(true);
      expect(screenErr.getByTestId("thread-steer-submit-btn").getAttribute("aria-disabled")).toBe("true");
      await screenErr.press(screenErr.getByTestId("thread-steer-submit-btn"));

      await screenErr.press(screenErr.getByTestId("thread-card-thr_live_gate_failed"));
      const retryErr = await screenErr.waitFor(() => screenErr.queryByTestId("thread-retry-btn"));
      const archiveErr = screenErr.getByTestId("thread-archive-btn");
      expect(retryErr.getAttribute("aria-disabled")).toBe("true");
      expect(archiveErr.getAttribute("aria-disabled")).toBe("true");
      await screenErr.press(retryErr);
      await screenErr.press(archiveErr);

      expect(
        errPaths.some(
          (p) => p.includes("/approve") || p.includes("/steer") || p.includes("/retry") || p.includes("/archive"),
        ),
      ).toBe(false);
      await screenErr.unmount();
      activeScreen = null;
    }
  });
});

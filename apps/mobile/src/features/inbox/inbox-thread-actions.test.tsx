import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import React, { useMemo } from "react";
import {
  asApiTokenId,
  asApprovalId,
  asAuditBatchId,
  asDocumentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asUserId,
  computeTomorrowMorningIso,
  type AdeThreadBinding,
  type Space,
  type ThreadTokenScopeSummary,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import { InkadeClient, type FetchLike } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { resolveBindingEndActionKind } from "../../components/threads/threads-helpers.ts";
import {
  createMockInkadeFetch,
  type MobileScreenSeedData,
} from "../../test-utils/rn-mock-client.ts";
import { createMobileSeedState, SEED_FIXED_ISO } from "../../test-utils/rn-mock-fixtures.ts";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";

let InboxTabScreen: React.ComponentType;
let useMobileInboxActions: typeof import("./useMobileInboxActions.ts").useMobileInboxActions;
let activeScreen: RenderedMobileScreen | null = null;

function InboxWithCustomWhoami({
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
      <InboxTabScreen />
    </InkadeSdkProvider>
  );
}

beforeAll(async () => {
  await ensureRnModuleMocks();
  InboxTabScreen = (await import("../../../app/(tabs)/inbox.tsx")).default;
  useMobileInboxActions = (await import("./useMobileInboxActions.ts")).useMobileInboxActions;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

function makeBinding(
  overrides: Partial<AdeThreadBinding> & Pick<AdeThreadBinding, "id">,
): AdeThreadBinding {
  const base = createMobileSeedState().threadBindings[0]!;
  return {
    ...base,
    ...overrides,
    lastSyncedAt: SEED_FIXED_ISO,
  };
}

describe("Inbox decision center — approvals (options[] & adjusted), conflicts, stop/remove, scope shield & fail-closed gating", () => {
  test("supports approval options[], adjusted review notes with required validation, and expiresAt lockout", async () => {
    const base = createMobileSeedState();
    const optionsBinding = makeBinding({
      id: asThreadBindingId("thr_options_1"),
      title: "Choose patch scope",
      status: "waiting_input",
      pendingApproval: {
        id: asApprovalId("apr_options_1"),
        action: "Select edit mode",
        risk: "medium",
        options: ["Apply summary only", "Keep citations"],
        decision: null,
        decidedAt: null,
      },
    });
    const adjustBinding = makeBinding({
      id: asThreadBindingId("thr_adjust_1"),
      title: "Needs adjustment",
      status: "waiting_input",
      pendingApproval: {
        id: asApprovalId("apr_adjust_1"),
        action: "Rewrite introduction",
        risk: "low",
        decision: null,
        decidedAt: null,
      },
    });
    const expiredBinding = makeBinding({
      id: asThreadBindingId("thr_expired_1"),
      title: "Expired approval",
      status: "waiting_input",
      pendingApproval: {
        id: asApprovalId("apr_expired_1"),
        action: "Apply stale patch",
        risk: "low",
        expiresAt: "2020-01-01T00:00:00.000Z",
        decision: null,
        decidedAt: null,
      },
    });

    const screen = await renderMobileScreen(<InboxTabScreen />, {
      routeParams: { tab: "pending" },
      seedData: {
        threadBindings: [optionsBinding, adjustBinding, expiredBinding],
        documents: base.documents,
      },
    });
    activeScreen = screen;

    const optionBtn = await screen.waitFor(() =>
      screen.queryByTestId("inbox-approval-option-thr_options_1-0"),
    );
    await screen.press(optionBtn);
    await screen.waitFor(() =>
      screen.requests.some(
        (r) =>
          r.method === "POST" &&
          r.path === "/api/v1/thread-bindings/thr_options_1/approve" &&
          (r.body as { readonly decision?: string; readonly note?: string }).decision === "approved" &&
          (r.body as { readonly note?: string }).note === "Apply summary only",
      ),
    );

    await screen.press(screen.getByTestId("inbox-adjust-toggle-thr_adjust_1"));
    await screen.press(screen.getByTestId("inbox-adjust-submit-thr_adjust_1"));
    expect(screen.getByText(enUS.validation.required)).toBeTruthy();

    await screen.changeText(
      screen.getByTestId("inbox-adjust-input-thr_adjust_1") as unknown as HTMLInputElement,
      "Limit edits to conclusion paragraph",
    );
    await screen.press(screen.getByTestId("inbox-adjust-submit-thr_adjust_1"));
    await screen.waitFor(() =>
      screen.requests.some(
        (r) =>
          r.method === "POST" &&
          r.path === "/api/v1/thread-bindings/thr_adjust_1/approve" &&
          (r.body as { readonly decision?: string; readonly note?: string }).decision === "adjusted" &&
          (r.body as { readonly note?: string }).note === "Limit edits to conclusion paragraph",
      ),
    );

    expect(screen.queryByTestId("inbox-approval-expired-thr_expired_1")).toBeTruthy();
    expect(screen.getByTestId("inbox-approve-thr_expired_1").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("inbox-adjust-toggle-thr_expired_1").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("inbox-reject-thr_expired_1").getAttribute("aria-disabled")).toBe("true");
  });

  test("handles concurrent thread conflicts inline with Stop one and direct document Diff navigation (never /threads)", async () => {
    const base = createMobileSeedState();
    const doc = base.documents[0]!;
    const activeA = makeBinding({
      id: asThreadBindingId("thr_cfl_a"),
      title: "Codex Refactor Run",
      adeKind: "codex",
      status: "running",
      target: { entityType: "document", entityId: doc.id },
      targetTitle: doc.title,
      pendingApproval: {
        id: asApprovalId("apr_cfl_diff"),
        action: "Edit doc",
        risk: "low",
        diffPreview: { oldSnippet: "old line", newSnippet: "new line" },
        decision: "approved",
        decidedAt: SEED_FIXED_ISO,
      },
    });
    const activeB = makeBinding({
      id: asThreadBindingId("thr_cfl_b"),
      title: "Claude Summary Run",
      adeKind: "claude-code",
      status: "running",
      target: { entityType: "document", entityId: doc.id },
      targetTitle: doc.title,
      pendingApproval: null,
    });

    const digestDoc = {
      ...doc,
      id: asDocumentId("doc_digest_review"),
      spaceId: asSpaceId("spc_inbox"),
      unreadAgentUpdate: true,
      lastEditedByType: "agent" as const,
      auditBatchId: asAuditBatchId("bat_digest_review"),
      batchSummary: "Agent edited 2 sections",
    };

    const screen = await renderMobileScreen(<InboxTabScreen />, {
      routeParams: { tab: "pending" },
      seedData: {
        threadBindings: [activeA, activeB],
        documents: [digestDoc, ...base.documents],
      },
    });
    activeScreen = screen;

    const conflictId = `cfl:document:${doc.id}:document`;
    const diffToggle = await screen.waitFor(() =>
      screen.queryByTestId(`inbox-conflict-diff-${conflictId}`),
    );
    await screen.press(diffToggle);
    await screen.waitFor(() =>
      screen.queryByTestId(`inbox-conflict-inline-diff-${conflictId}`),
    );

    await screen.press(screen.getByTestId(`inbox-conflict-open-doc-${conflictId}`));
    expect(screen.routerCalls).toContainEqual({
      method: "push",
      target: `/doc/${doc.id}?reviewDiff=true`,
    });

    await screen.press(screen.getByTestId("inbox-digest-diff-doc_digest_review"));
    expect(screen.routerCalls).toContainEqual({
      method: "push",
      target: "/doc/doc_digest_review?reviewDiff=true",
    });

    const stopBtn = screen.getByTestId("inbox-conflict-stop-thr_cfl_a");
    expect(screen.queryByTestId("inbox-conflict-remove-thr_cfl_a")).toBeNull();
    await screen.press(stopBtn);
    await screen.waitFor(() =>
      screen.requests.some(
        (r) => r.method === "POST" && r.path === "/api/v1/thread-bindings/thr_cfl_a/cancel",
      ),
    );
    await screen.waitFor(
      () => screen.queryByTestId(`inbox-conflict-${conflictId}`) === null,
    );
    expect(
      screen.routerCalls.some((c) => typeof c.target === "string" && c.target.includes("/threads")),
    ).toBe(false);
  });

  test("enforces mutually exclusive stop/remove semantics and direct entity routing", async () => {
    expect(resolveBindingEndActionKind("queued")).toBe("stop");
    expect(resolveBindingEndActionKind("running")).toBe("stop");
    expect(resolveBindingEndActionKind("waiting_input")).toBe("stop");
    expect(resolveBindingEndActionKind("completed")).toBe("remove");
    expect(resolveBindingEndActionKind("failed")).toBe("remove");
    expect(resolveBindingEndActionKind("canceled")).toBe("remove");
    expect(resolveBindingEndActionKind("expired")).toBe("remove");
    expect(resolveBindingEndActionKind("archived")).toBeNull();

    const projectBinding = makeBinding({
      id: asThreadBindingId("thr_project_inbox_1"),
      title: "Project approval",
      status: "waiting_input",
      target: { entityType: "project", entityId: asProjectId("prj_thread_1") },
      pendingApproval: {
        id: asApprovalId("apr_prj_1"),
        action: "Update roadmap",
        risk: "low",
        decision: null,
        decidedAt: null,
      },
    });
    const spaceBinding = makeBinding({
      id: asThreadBindingId("thr_space_inbox_1"),
      title: "Space failed",
      status: "failed",
      target: { entityType: "space", entityId: asSpaceId("spc_thread_1") },
      pendingApproval: null,
      lastSummary: "Timed out",
    });
    const taskBinding = makeBinding({
      id: asThreadBindingId("thr_task_inbox_1"),
      title: "Task approval",
      status: "waiting_input",
      target: { entityType: "task", entityId: asTaskId("tsk_mobile_open") },
      pendingApproval: {
        id: asApprovalId("apr_tsk_1"),
        action: "Confirm estimate",
        risk: "low",
        decision: null,
        decidedAt: null,
      },
    });

    const screen = await renderMobileScreen(<InboxTabScreen />, {
      routeParams: { tab: "pending" },
      seedData: {
        threadBindings: [projectBinding, spaceBinding, taskBinding],
      },
    });
    activeScreen = screen;

    const removeBtn = await screen.waitFor(() =>
      screen.queryByTestId("inbox-archive-binding-thr_space_inbox_1"),
    );
    expect(screen.queryByTestId("inbox-stop-thr_space_inbox_1")).toBeNull();

    await screen.press(screen.getByTestId("inbox-approval-thr_project_inbox_1"));
    expect(screen.routerCalls).toContainEqual({
      method: "push",
      target: "/project/prj_thread_1",
    });

    await screen.press(screen.getByTestId("inbox-diff-thr_task_inbox_1"));
    expect(screen.routerCalls).toContainEqual({
      method: "push",
      target: "/task/tsk_mobile_open",
    });

    await screen.press(screen.getByTestId("inbox-failed-thr_space_inbox_1"));
    expect(screen.routerCalls).toContainEqual({
      method: "push",
      target: "/space/spc_thread_1",
    });

    await screen.press(removeBtn);
    await screen.waitFor(() =>
      screen.requests.some(
        (r) => r.method === "POST" && r.path === "/api/v1/thread-bindings/thr_space_inbox_1/archive",
      ),
    );
    await screen.waitFor(
      () => screen.queryByTestId("inbox-failed-thr_space_inbox_1") === null,
    );
  });

  test("Workspace Owner never projects human whoami onto inbox-scope-shield-pill when tokenScopeSummary is read_only or null", async () => {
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
    const screen1 = await renderMobileScreen(<InboxTabScreen />, {
      routeParams: { tab: "pending" },
      seedData: { whoami: ownerWhoami, threadBindings: [roBinding] },
    });
    activeScreen = screen1;

    const pill = await screen1.waitFor(() => screen1.queryByTestId("inbox-scope-shield-pill"));
    expect(pill.textContent).toContain(enUS.mobile.threads.scopeReadOnly);
    expect(pill.textContent).not.toContain(enUS.mobile.threads.scopeWritable);
    expect(screen1.getByTestId("inbox-approve-thr_owner_ro").getAttribute("aria-disabled")).not.toBe("true");
    await screen1.unmount();
    activeScreen = null;

    const nullBinding = makeBinding({
      id: asThreadBindingId("thr_owner_null"),
      title: "Unattributed External Binding",
      status: "waiting_input",
      tokenScopeSummary: null,
      pendingApproval: {
        id: asApprovalId("apr_owner_null"),
        action: "Summarize null",
        risk: "low",
        decision: null,
        decidedAt: null,
      },
    });
    const screen2 = await renderMobileScreen(<InboxTabScreen />, {
      routeParams: { tab: "pending" },
      seedData: { whoami: ownerWhoami, threadBindings: [nullBinding] },
    });
    activeScreen = screen2;
    await screen2.waitFor(() => screen2.queryByTestId("inbox-approval-thr_owner_null"));
    expect(screen2.queryByTestId("inbox-scope-shield-pill")).toBeNull();
  });

  test("viewer user, read token, and append token enforce isOperatorReadOnly and disable approve, adjust, reject, stop, retry, remove, and undoBatch", async () => {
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
          options: ["Option A"],
          decision: null,
          decidedAt: null,
        },
      });
      const failedBinding = makeBinding({
        id: asThreadBindingId("thr_op_ro_fail"),
        title: "Failed Binding",
        status: "failed",
        tokenScopeSummary: writableSummary,
        pendingApproval: null,
      });

      const screen = await renderMobileScreen(<InboxTabScreen />, {
        routeParams: { tab: "pending" },
        seedData: { whoami, threadBindings: [pendingBinding, failedBinding] },
      });
      activeScreen = screen;

      const approveBtn = await screen.waitFor(() =>
        screen.queryByTestId("inbox-approve-thr_op_ro_pending"),
      );
      expect(approveBtn.getAttribute("aria-disabled")).toBe("true");
      expect(screen.getByTestId("inbox-adjust-toggle-thr_op_ro_pending").getAttribute("aria-disabled")).toBe("true");
      expect(screen.getByTestId("inbox-reject-thr_op_ro_pending").getAttribute("aria-disabled")).toBe("true");
      expect(screen.getByTestId("inbox-stop-thr_op_ro_pending").getAttribute("aria-disabled")).toBe("true");
      expect(screen.getByTestId("inbox-approval-option-thr_op_ro_pending-0").getAttribute("aria-disabled")).toBe("true");
      expect(screen.getByTestId("inbox-retry-thr_op_ro_fail").getAttribute("aria-disabled")).toBe("true");
      expect(screen.getByTestId("inbox-archive-binding-thr_op_ro_fail").getAttribute("aria-disabled")).toBe("true");

      await screen.press(approveBtn);
      await screen.press(screen.getByTestId("inbox-retry-thr_op_ro_fail"));
      await screen.press(screen.getByTestId("inbox-archive-binding-thr_op_ro_fail"));
      expect(
        screen.requests.some(
          (r) =>
            r.path.includes("/approve") ||
            r.path.includes("/cancel") ||
            r.path.includes("/retry") ||
            r.path.includes("/archive"),
        ),
      ).toBe(false);

      await screen.unmount();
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
      title: "Approval Live Gate",
      status: "waiting_input",
      pendingApproval: {
        id: asApprovalId("apr_live_gate"),
        action: "Apply live patch",
        risk: "low",
        decision: null,
        decidedAt: null,
      },
    });
    const failedBinding = makeBinding({
      id: asThreadBindingId("thr_live_gate_failed"),
      title: "Failed Live Gate",
      status: "failed",
      pendingApproval: null,
    });

    // 1. Live whoamiQuery isPending -> buttons stay disabled despite cached writable owner; once resolved, unlock.
    const whoamiDeferred: { resolve: ((res: Response) => void) | null } = { resolve: null };
    const pendingSeed: MobileScreenSeedData = {
      whoami: ownerWhoami,
      threadBindings: [pendingBinding, failedBinding],
    };
    const pendingPaths: string[] = [];
    const screenPending = await renderMobileScreen(
      <InboxWithCustomWhoami
        seedData={pendingSeed}
        onWhoamiRequest={() =>
          new Promise<Response>((resolve) => {
            whoamiDeferred.resolve = resolve;
          })
        }
        onMutationPath={(path) => pendingPaths.push(path)}
      />,
      { routeParams: { tab: "pending" }, seedData: pendingSeed, isOnline: true },
    );
    activeScreen = screenPending;

    try {
      const approvePending = await screenPending.waitFor(() =>
        screenPending.queryByTestId("inbox-approve-thr_live_gate_pending"),
      );
      expect(approvePending.getAttribute("aria-disabled")).toBe("true");
      expect(
        screenPending.getByTestId("inbox-adjust-toggle-thr_live_gate_pending").getAttribute("aria-disabled"),
      ).toBe("true");
      expect(screenPending.getByTestId("inbox-reject-thr_live_gate_pending").getAttribute("aria-disabled")).toBe(
        "true",
      );
      expect(screenPending.getByTestId("inbox-retry-thr_live_gate_failed").getAttribute("aria-disabled")).toBe(
        "true",
      );
      expect(
        screenPending.getByTestId("inbox-archive-binding-thr_live_gate_failed").getAttribute("aria-disabled"),
      ).toBe("true");

      await screenPending.press(approvePending);
      await screenPending.press(screenPending.getByTestId("inbox-retry-thr_live_gate_failed"));
      expect(
        pendingPaths.some(
          (p) => p.includes("/approve") || p.includes("/cancel") || p.includes("/retry") || p.includes("/archive"),
        ),
      ).toBe(false);

      whoamiDeferred.resolve?.(
        new Response(JSON.stringify(ownerWhoami), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      await screenPending.waitFor(
        () =>
          screenPending.getByTestId("inbox-approve-thr_live_gate_pending").getAttribute("aria-disabled") !==
          "true",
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

    // 2. Live whoamiQuery isError (401 and 500) -> stays strictly fail-closed.
    for (const statusCode of [401, 500] as const) {
      const errSeed: MobileScreenSeedData = {
        whoami: ownerWhoami,
        threadBindings: [pendingBinding, failedBinding],
      };
      const errPaths: string[] = [];
      let whoamiCalls = 0;
      const screenErr = await renderMobileScreen(
        <InboxWithCustomWhoami
          seedData={errSeed}
          onWhoamiRequest={() => {
            whoamiCalls += 1;
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  error: {
                    code: statusCode === 401 ? "UNAUTHORIZED" : "INTERNAL_ERROR",
                    message: "Whoami failed",
                  },
                }),
                { status: statusCode, headers: { "content-type": "application/json" } },
              ),
            );
          }}
          onMutationPath={(path) => errPaths.push(path)}
        />,
        { routeParams: { tab: "pending" }, seedData: errSeed, isOnline: true },
      );
      activeScreen = screenErr;

      await screenErr.waitFor(() => whoamiCalls >= 1);
      const approveErr = await screenErr.waitFor(() =>
        screenErr.queryByTestId("inbox-approve-thr_live_gate_pending"),
      );
      expect(approveErr.getAttribute("aria-disabled")).toBe("true");
      expect(screenErr.getByTestId("inbox-reject-thr_live_gate_pending").getAttribute("aria-disabled")).toBe(
        "true",
      );
      expect(screenErr.getByTestId("inbox-retry-thr_live_gate_failed").getAttribute("aria-disabled")).toBe(
        "true",
      );
      await screenErr.press(approveErr);
      await screenErr.press(screenErr.getByTestId("inbox-retry-thr_live_gate_failed"));
      expect(
        errPaths.some(
          (p) => p.includes("/approve") || p.includes("/cancel") || p.includes("/retry") || p.includes("/archive"),
        ),
      ).toBe(false);

      await screenErr.unmount();
      activeScreen = null;
    }
  });

  test("P1-4: read-only operator blocks all 6 document triage actions, hides swipe actions, and disables doc/digest unsnooze", async () => {
    const baseSeed = createMobileSeedState();
    const viewerWhoami = {
      ...baseSeed.whoami,
      principalKind: "user" as const,
      userId: asUserId("usr_viewer_doc_ro"),
      workspaceRole: "viewer" as const,
      scope: {
        permission: "read" as const,
        spaceIds: "*" as const,
        includeDescendants: true,
        denyHardDelete: true,
      },
      effectiveSummary: {
        ...baseSeed.whoami.effectiveSummary,
        permission: "read" as const,
        allowedSpaceIds: "*" as const,
        denyHardDelete: true,
      },
    };
    const tomorrowIso = computeTomorrowMorningIso();
    const snoozedClipDoc = {
      ...baseSeed.documents[0]!,
      id: asDocumentId("doc_ro_snoozed_clip"),
      kind: "clip" as const,
      spaceId: asSpaceId("spc_inbox"),
      title: "Read-Only Snoozed Clip",
      triage: {
        archived: false,
        snoozedUntil: tomorrowIso,
        markedUnread: false,
        noteMarkdown: null,
      },
    };
    const snoozedDigestDoc = {
      ...baseSeed.documents[0]!,
      id: asDocumentId("doc_ro_snoozed_digest"),
      kind: "article" as const,
      spaceId: asSpaceId("spc_research"),
      title: "Read-Only Snoozed Digest",
      unreadAgentUpdate: true,
      triage: {
        archived: false,
        snoozedUntil: tomorrowIso,
        markedUnread: false,
        noteMarkdown: null,
      },
    };
    const activeClipDoc = {
      ...baseSeed.documents[0]!,
      id: asDocumentId("doc_ro_active_clip"),
      kind: "clip" as const,
      spaceId: asSpaceId("spc_inbox"),
      title: "Read-Only Active Clip",
      triage: {
        archived: false,
        snoozedUntil: null,
        markedUnread: false,
        noteMarkdown: null,
      },
    };

    let capturedActions: ReturnType<typeof useMobileInboxActions> | null = null;
    function ReadOnlyActionsProbe(): React.ReactElement {
      capturedActions = useMobileInboxActions({ isOperatorReadOnly: true });
      return <InboxTabScreen />;
    }

    const screen = await renderMobileScreen(<ReadOnlyActionsProbe />, {
      seedData: {
        whoami: viewerWhoami,
        documents: [snoozedClipDoc, snoozedDigestDoc, activeClipDoc],
        threadBindings: [],
      },
    });
    activeScreen = screen;

    await screen.press(await screen.waitFor(() => screen.queryByTestId("inbox-seg-snoozed")));
    const unsnoozeClipBtn = await screen.waitFor(() =>
      screen.queryByTestId(`inbox-unsnooze-${snoozedClipDoc.id}`),
    );
    const unsnoozeDigestBtn = await screen.waitFor(() =>
      screen.queryByTestId(`inbox-unsnooze-${snoozedDigestDoc.id}`),
    );
    expect(unsnoozeClipBtn.getAttribute("aria-disabled")).toBe("true");
    expect(unsnoozeDigestBtn.getAttribute("aria-disabled")).toBe("true");

    await screen.press(unsnoozeClipBtn);
    await screen.press(unsnoozeDigestBtn);

    await screen.press(screen.getByTestId("inbox-seg-clips"));
    await screen.waitFor(() => screen.queryByTestId(`inbox-row-${activeClipDoc.id}`));
    expect(screen.queryByTestId(`inbox-swipe-archive-${activeClipDoc.id}`)).toBeNull();
    expect(screen.queryByTestId(`inbox-swipe-snooze-${activeClipDoc.id}`)).toBeNull();
    expect(screen.queryByTestId(`inbox-swipe-move-${activeClipDoc.id}`)).toBeNull();
    expect(screen.queryByTestId(`inbox-swipe-trash-${activeClipDoc.id}`)).toBeNull();

    const targetSpace: Space = baseSeed.spaces.find((s) => s.id === "spc_research") ?? baseSeed.spaces[0]!;
    await capturedActions!.archiveDoc(activeClipDoc);
    await capturedActions!.moveToSpace(activeClipDoc, targetSpace);
    await capturedActions!.snoozeForLater(activeClipDoc);
    await capturedActions!.unsnoozeDoc(snoozedClipDoc);
    await capturedActions!.trashDoc(activeClipDoc);
    const saved = await capturedActions!.saveArchiveNote(activeClipDoc, "blocked");
    expect(saved).toBe(false);

    expect(
      screen.requests.some(
        (r) =>
          (r.method === "PATCH" || r.method === "DELETE" || r.method === "POST") &&
          r.path.includes("/documents"),
      ),
    ).toBe(false);
    expect(
      screen.seedState.documents.find((d) => d.id === snoozedClipDoc.id)?.triage?.snoozedUntil,
    ).toBe(tomorrowIso);
    expect(
      screen.seedState.documents.find((d) => d.id === snoozedDigestDoc.id)?.triage?.snoozedUntil,
    ).toBe(tomorrowIso);
  });

  test("forwards expectedVersion: doc.version on every mobile document triage action", async () => {
    const baseSeed = createMobileSeedState();
    const versionedClip = {
      ...baseSeed.documents[0]!,
      id: asDocumentId("doc_mob_ver_lock"),
      kind: "clip" as const,
      spaceId: asSpaceId("spc_inbox"),
      title: "Mobile Versioned Clip",
      version: 5,
      triage: { archived: false, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
    };
    const targetSpace: Space =
      baseSeed.spaces.find((s) => s.id !== versionedClip.spaceId && s.archivedAt === null) ??
      baseSeed.spaces[0]!;

    let actions: ReturnType<typeof useMobileInboxActions> | null = null;
    function Probe(): React.ReactElement {
      actions = useMobileInboxActions();
      return <InboxTabScreen />;
    }

    const screen = await renderMobileScreen(<Probe />, {
      seedData: { documents: [versionedClip] },
    });
    activeScreen = screen;

    const readMergedPatchOp = async () => {
      const pending = await screen.outboxStore.listMutations();
      expect(pending).toHaveLength(1);
      const op = pending[0]!.op;
      if (op.op !== "object.patch" || op.entityType !== "document") {
        throw new Error(`Expected document object.patch op, got ${op.op}`);
      }
      return op;
    };

    await actions!.archiveDoc(versionedClip);
    let patchOp = await readMergedPatchOp();
    expect(patchOp.expectedVersion).toBe(5);
    expect(patchOp.patch.triagePatch).toMatchObject({ archived: true });

    await actions!.moveToSpace(versionedClip, targetSpace);
    patchOp = await readMergedPatchOp();
    expect(patchOp.expectedVersion).toBe(5);
    expect(patchOp.patch.spaceId).toBe(targetSpace.id);

    await actions!.snoozeForLater(versionedClip);
    patchOp = await readMergedPatchOp();
    expect(patchOp.expectedVersion).toBe(5);
    expect(typeof (patchOp.patch.triagePatch as { snoozedUntil?: unknown } | undefined)?.snoozedUntil).toBe("string");

    await actions!.unsnoozeDoc(versionedClip);
    patchOp = await readMergedPatchOp();
    expect(patchOp.expectedVersion).toBe(5);
    expect(patchOp.patch.triagePatch).toMatchObject({ snoozedUntil: null });

    const saved = await actions!.saveArchiveNote(versionedClip, "follow up");
    expect(saved).toBe(true);
    patchOp = await readMergedPatchOp();
    expect(patchOp.expectedVersion).toBe(5);
    expect(patchOp.patch.triagePatch).toMatchObject({ noteMarkdown: "follow up" });
  });
});

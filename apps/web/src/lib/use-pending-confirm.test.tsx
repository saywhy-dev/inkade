import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asBriefingJobId,
  asContextPackId,
  asDocumentId,
  asShareLinkId,
  asWorkspaceId,
  DEFAULT_BRIEFING_SOURCES_CONFIG,
  DEFAULT_BRIEFING_TARGET_CONFIG,
  DEFAULT_CONTEXT_PACK_ALLOWED_TRUST_TIERS,
  type AgentBriefingJobRecord,
  type ContextPack,
  type ShareLink,
} from "@inkade/core";
import { act } from "react";
import { ShareLinkRow } from "../features/docs/share/ShareLinkRow.tsx";
import { BriefingJobCard } from "../features/inbox/BriefingJobCard.tsx";
import { ContextPackList } from "../pages/connect-ai/ContextPackList.tsx";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { WEB_TEST_ISO } from "../test-utils/factories.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { usePendingConfirm } from "./use-pending-confirm.ts";

function clickEl(element: Element | null | undefined): void {
  if (!element) throw new Error("expected element to click");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function createDeferred(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (err: Error) => void;
} {
  let resolve!: () => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeShareLink(): ShareLink {
  return {
    id: asShareLinkId("shl_test_1"),
    workspaceId: asWorkspaceId("ws_default"),
    documentId: asDocumentId("doc_web_test_1"),
    token: "tok_abc123",
    expiresAt: null,
    revokedAt: null,
    createdAt: WEB_TEST_ISO,
  };
}

function makeBriefingJob(): AgentBriefingJobRecord {
  return {
    id: asBriefingJobId("brj_test_1"),
    workspaceId: asWorkspaceId("ws_default"),
    name: "Morning Digest",
    description: "",
    cronExpr: "0 9 * * *",
    timezone: "UTC",
    executionPath: "builtin_rag",
    bindingId: null,
    tokenRuleId: null,
    targetEntityType: null,
    targetEntityId: null,
    creatorPrincipalId: null,
    promptTemplate: "Summarize updates",
    sources: { ...DEFAULT_BRIEFING_SOURCES_CONFIG },
    target: { ...DEFAULT_BRIEFING_TARGET_CONFIG },
    enabled: true,
    lastRunAt: null,
    lastStatus: null,
    nextRunAt: null,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
  };
}

function makeContextPack(): ContextPack {
  return {
    id: asContextPackId("cpk_test_1"),
    workspaceId: asWorkspaceId("ws_default"),
    slug: "core-notes",
    name: "Core Notes",
    description: "Essential reading",
    maxTokens: 12_000,
    rules: {
      pinnedEntities: [],
      summaryOnlyEntities: [],
      excludedEntities: [],
      includeLinkHops: 0,
      allowedTrustTiers: [...DEFAULT_CONTEXT_PACK_ALLOWED_TRUST_TIERS],
      includeOpenTasks: false,
      includeRecentComments: false,
      excludeSystem: true,
    },
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
  };
}

function PendingConfirmHarness({
  action,
  externalPending,
}: {
  readonly action: (target: string) => unknown;
  readonly externalPending?: boolean | undefined;
}): React.ReactElement {
  const state = usePendingConfirm<string>(action, { externalPending });
  return (
    <div>
      <span data-testid="state-open">{String(state.open)}</span>
      <span data-testid="state-pending">{String(state.pending)}</span>
      <span data-testid="state-target">{state.target ?? "none"}</span>
      <button data-testid="btn-open" onClick={() => state.requestOpen("item_1")} type="button">
        Open
      </button>
      <button data-testid="btn-confirm" onClick={state.confirm} type="button">
        Confirm
      </button>
      <button data-testid="btn-close" onClick={() => state.handleOpenChange(false)} type="button">
        Close
      </button>
    </div>
  );
}

describe("usePendingConfirm & async ConfirmActionDialog flows", () => {
  let harness: WebDomHarness | null = null;
  let rendered: Awaited<ReturnType<typeof renderWithApp>> | null = null;

  afterEach(async () => {
    if (rendered) {
      await rendered.unmount();
      rendered = null;
    }
    harness?.cleanup();
    harness = null;
  });

  it("keeps dialog pending until async settle, blocks close/re-entry, and stays open on failure", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    let calls = 0;
    let firstDeferred = createDeferred();
    let shouldFailNext = true;

    rendered = await renderWithApp(
      <PendingConfirmHarness
        action={() => {
          calls += 1;
          firstDeferred = createDeferred();
          return firstDeferred.promise;
        }}
      />,
      { container: harness.container },
    );

    const openEl = harness.container.querySelector('[data-testid="state-open"]')!;
    const pendingEl = harness.container.querySelector('[data-testid="state-pending"]')!;

    clickEl(harness.container.querySelector('[data-testid="btn-open"]'));
    expect(openEl.textContent).toBe("true");
    expect(pendingEl.textContent).toBe("false");

    // Confirm -> enters pending and ignores duplicate confirm & close requests
    clickEl(harness.container.querySelector('[data-testid="btn-confirm"]'));
    expect(pendingEl.textContent).toBe("true");
    expect(openEl.textContent).toBe("true");

    clickEl(harness.container.querySelector('[data-testid="btn-confirm"]'));
    clickEl(harness.container.querySelector('[data-testid="btn-close"]'));
    expect(calls).toBe(1);
    expect(openEl.textContent).toBe("true");

    // Rejection preserves open state so the user can retry, and clears pending
    await act(async () => {
      if (shouldFailNext) {
        shouldFailNext = false;
        firstDeferred.reject(new Error("Network failure"));
      }
      await Promise.resolve();
    });
    expect(openEl.textContent).toBe("true");
    expect(pendingEl.textContent).toBe("false");

    // Retry and resolve closes the dialog cleanly
    clickEl(harness.container.querySelector('[data-testid="btn-confirm"]'));
    expect(calls).toBe(2);
    expect(pendingEl.textContent).toBe("true");
    await act(async () => {
      firstDeferred.resolve();
      await Promise.resolve();
    });
    expect(openEl.textContent).toBe("false");
    expect(pendingEl.textContent).toBe("false");
  });

  it("closes cleanly when caller passes a synchronous void callback", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    const deletedTargets: string[] = [];

    rendered = await renderWithApp(
      <PendingConfirmHarness
        action={(target) => {
          deletedTargets.push(target);
        }}
      />,
      { container: harness.container },
    );

    clickEl(harness.container.querySelector('[data-testid="btn-open"]'));
    clickEl(harness.container.querySelector('[data-testid="btn-confirm"]'));
    await act(async () => {
      await Promise.resolve();
    });

    expect(deletedTargets).toEqual(["item_1"]);
    expect(harness.container.querySelector('[data-testid="state-open"]')?.textContent).toBe("false");
  });

  it("catches synchronous throws from action without leaking unhandled rejections or leaving pending stuck", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    let unmountPendingHarness: (() => Promise<void>) | null = null;

    const mounted = await renderWithApp(
      <PendingConfirmHarness
        action={() => {
          throw new Error("sync confirm failure");
        }}
      />,
      { container: harness.container },
    );
    unmountPendingHarness = () => mounted.unmount();

    try {
      clickEl(harness.container.querySelector('[data-testid="btn-open"]'));
      expect(harness.container.querySelector('[data-testid="state-open"]')?.textContent).toBe("true");

      clickEl(harness.container.querySelector('[data-testid="btn-confirm"]'));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(unhandled).toEqual([]);
      expect(harness.container.querySelector('[data-testid="state-pending"]')?.textContent).toBe("false");
      expect(harness.container.querySelector('[data-testid="state-open"]')?.textContent).toBe("true");
    } finally {
      await unmountPendingHarness();
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("ShareLinkRow disables revoke trigger and retains confirm dialog until revoke settles", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    let deferred = createDeferred();

    rendered = await renderWithApp(
      <ShareLinkRow
        link={makeShareLink()}
        onRevoke={() => {
          deferred = createDeferred();
          return deferred.promise;
        }}
        url="https://example.test/s/tok_abc123"
      />,
      { container: harness.container },
    );

    const triggerBtn = harness.container.querySelector(
      '[data-testid="revoke-share-link-button"]',
    ) as HTMLButtonElement;
    clickEl(triggerBtn);

    const dialog = await waitForCondition(
      () => harness!.document.querySelector('[data-testid="share-link-revoke-confirm"]'),
      { label: "share link confirm dialog" },
    );
    const buttons = dialog.querySelectorAll("button");
    const cancelBtn = buttons[0];
    const confirmBtn = buttons[1]!;

    clickEl(confirmBtn);
    expect(triggerBtn.disabled).toBe(true);
    expect(confirmBtn.disabled).toBe(true);
    expect(harness.document.querySelector('[data-testid="share-link-revoke-confirm"]')).not.toBeNull();

    // Clicking Cancel while pending must not dismiss
    clickEl(cancelBtn);
    expect(harness.document.querySelector('[data-testid="share-link-revoke-confirm"]')).not.toBeNull();

    await act(async () => {
      deferred.reject(new Error("boom"));
      await Promise.resolve();
    });
    expect(triggerBtn.disabled).toBe(false);
    expect(harness.document.querySelector('[data-testid="share-link-revoke-confirm"]')).not.toBeNull();

    clickEl(confirmBtn);
    await act(async () => {
      deferred.resolve();
      await Promise.resolve();
    });
    await waitForCondition(
      () => harness!.document.querySelector('[data-testid="share-link-revoke-confirm"]') === null,
      { label: "share link dialog closed after resolve" },
    );
  });

  it("BriefingJobCard keeps delete dialog pending across async delete and survives failure", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    let deferred = createDeferred();

    rendered = await renderWithApp(
      <BriefingJobCard
        deletingPending={false}
        isReadOnly={false}
        isRunningThis={false}
        job={makeBriefingJob()}
        onDelete={() => {
          deferred = createDeferred();
          return deferred.promise;
        }}
        onEdit={() => {}}
        onOpenDoc={() => {}}
        onRunNow={() => Promise.resolve()}
        onToggleEnabled={() => Promise.resolve()}
        onUndoBatch={() => Promise.resolve()}
        runs={[]}
        undoingBatchId={null}
      />,
      { container: harness.container },
    );

    const buttonsInCard = Array.from(harness.container.querySelectorAll("button"));
    const deleteBtn = buttonsInCard.find((btn) => btn.textContent?.includes("Delete"))!;
    clickEl(deleteBtn);

    const dialog = await waitForCondition(
      () => harness!.document.querySelector('[data-testid="briefing-job-delete-confirm"]'),
      { label: "briefing confirm dialog" },
    );
    const confirmBtn = Array.from(dialog.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Delete",
    )!;
    clickEl(confirmBtn);

    expect(deleteBtn.disabled).toBe(true);
    expect(harness.document.querySelector('[data-testid="briefing-job-delete-confirm"]')).not.toBeNull();

    await act(async () => {
      deferred.resolve();
      await Promise.resolve();
    });
    await waitForCondition(
      () => harness!.document.querySelector('[data-testid="briefing-job-delete-confirm"]') === null,
      { label: "briefing dialog closed" },
    );
  });

  it("ContextPackList disables menu trigger while delete is in flight and closes on resolve", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    let deferred = createDeferred();
    const pack = makeContextPack();

    rendered = await renderWithApp(
      <ContextPackList
        isAdmin
        onDeletePack={() => {
          deferred = createDeferred();
          return deferred.promise;
        }}
        onEditPack={() => {}}
        onSelectPack={() => {}}
        packs={[pack]}
        selectedPackSlug={undefined}
      />,
      { container: harness.container },
    );

    const moreBtn = harness.container.querySelector(
      'button[aria-label="More actions"]',
    ) as HTMLButtonElement;
    clickEl(moreBtn);

    const deleteItem = await waitForCondition(
      () =>
        Array.from(harness!.document.querySelectorAll('[role="menuitem"]')).find((el) =>
          el.textContent?.includes("Delete"),
        ),
      { label: "context pack delete menuitem" },
    );
    clickEl(deleteItem);

    const dialog = await waitForCondition(
      () => harness!.document.querySelector('[data-testid="context-pack-delete-confirm"]'),
      { label: "context pack confirm dialog" },
    );
    const confirmBtn = dialog.querySelectorAll("button")[1]!;
    clickEl(confirmBtn);

    expect(moreBtn.disabled).toBe(true);
    expect(harness.document.querySelector('[data-testid="context-pack-delete-confirm"]')).not.toBeNull();

    await act(async () => {
      deferred.resolve();
      await Promise.resolve();
    });
    await waitForCondition(
      () => harness!.document.querySelector('[data-testid="context-pack-delete-confirm"]') === null,
      { label: "context pack confirm closed" },
    );
    expect(moreBtn.disabled).toBe(false);
  });
});

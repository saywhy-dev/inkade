import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { StorageBucketsResponse } from "@inkade/core";
import { asDocumentId, asHighlightId, sha256Hex } from "@inkade/core";
import type {
  AutoMergeReviewRecord,
  DeadLetterRecord,
  OutboxMutationRecord,
  SyncDiagnosticEntry,
  SyncEngineState,
} from "@inkade/sync-engine";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { OfflineSyncSettings } from "../../pages/settings/OfflineSyncSettings.tsx";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import {
  AccountSwitchGuardDialog,
  AuthSyncBanner,
  AutoMergeReviewBanner,
  ConflictResolutionDrawer,
  DomainMigrationBanner,
  OrphanedHighlightBadge,
  PwaUpdatePromptBanner,
  QuotaDegradedBanner,
  SafariItpNoticeBanner,
  SyncStatusPill,
  useOptionalWebSyncContext,
  WebSyncProvider,
} from "./index.ts";

async function flushUi(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string): void {
  const proto = Object.getPrototypeOf(textarea) as HTMLTextAreaElement;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  descriptor?.set?.call(textarea, value);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
  textarea.dispatchEvent(new Event("change", { bubbles: true }));
}

function findButton(
  root: ParentNode,
  matcher: (label: string) => boolean,
): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
    matcher((btn.textContent ?? "").trim()),
  );
}

function makeSyncState(overrides: Partial<SyncEngineState> = {}): SyncEngineState {
  return {
    phase: "idle",
    online: true,
    isLeader: true,
    namespace: "ns_1234567890abcdef",
    clientId: "cli_test_01",
    serverInstanceId: "srv_test_01",
    syncEpoch: "ep_2026_01",
    lastSeq: 42,
    bootstrapComplete: true,
    pendingCount: 0,
    inFlightCount: 0,
    conflictCount: 0,
    deadLetterCount: 0,
    pendingBlobCount: 0,
    mergeReviewCount: 0,
    lastSyncAt: WEB_TEST_ISO,
    lastError: null,
    quotaDegradedLevel: 0,
    ...overrides,
  };
}

function makeConflictMutation(
  mutationId: string,
  docId: string,
  overrides: Partial<OutboxMutationRecord> = {},
): OutboxMutationRecord {
  const localContent = "# Draft Title\n\nLocal offline paragraph edit.";
  return {
    mutationId,
    clientId: "cli_test_01",
    clientSeq: 7,
    partitionKey: `doc:${docId}`,
    dependsOn: [],
    op: {
      kind: "document.update_content",
      entityId: asDocumentId(docId),
      baseVersion: 3,
      contentMarkdown: localContent,
      contentSha256: sha256Hex(localContent),
    },
    status: "conflict",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    conflictDetail: {
      entityId: asDocumentId(docId),
      baseVersion: 3,
      serverVersion: 5,
      localContentMarkdown: localContent,
      serverContentMarkdown: "# Server Title\n\nLatest server paragraph edit.",
      reason: "overlapping_changes",
      detectedAt: WEB_TEST_ISO,
    },
    ...overrides,
  };
}

describe("Wave 3C Sync UI Components", () => {
  let harness: WebDomHarness | null = null;
  let mounted: RenderedAppHandle | null = null;
  let prevStorageDesc: PropertyDescriptor | undefined;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
    prevStorageDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, "storage");
  });

  afterEach(async () => {
    if (mounted) {
      await mounted.unmount();
      mounted = null;
    }
    if (prevStorageDesc) {
      Object.defineProperty(globalThis.navigator, "storage", prevStorageDesc);
    }
    harness?.cleanup();
    harness = null;
  });

  it("SyncStatusPill covers quiet idle, offline, pending, conflict, session_expired, token_revoked, quota states and popover callbacks", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);

    const idleState = makeSyncState();
    mounted = await renderWithApp(<SyncStatusPill state={idleState} />, { container });
    await flushUi(3);

    const trigger = () => container.querySelector<HTMLButtonElement>('[data-testid="sync-status-pill"]');
    expect(trigger()?.getAttribute("data-sync-quiet")).toBe("true");
    expect(trigger()?.getAttribute("data-sync-tone")).toBe("quiet");
    expect(trigger()?.textContent).toBe("");
    expect(trigger()?.className).toContain("opacity-40");
    expect(trigger()?.querySelector(".bg-success")).toBeNull();

    await mounted.rerender(
      <SyncStatusPill state={makeSyncState({ phase: "bootstrapping" })} />,
    );
    expect(trigger()?.getAttribute("data-sync-tone")).toBe("syncing");
    expect(trigger()?.textContent).toContain("Initializing offline library");

    await mounted.rerender(<SyncStatusPill state={makeSyncState({ phase: "syncing" })} />);
    expect(trigger()?.getAttribute("data-sync-tone")).toBe("syncing");
    expect(trigger()?.textContent).toContain("Syncing");

    await mounted.rerender(
      <SyncStatusPill state={makeSyncState({ phase: "offline", online: false, pendingCount: 2 })} />,
    );
    expect(trigger()?.getAttribute("data-sync-quiet")).toBe("false");
    expect(trigger()?.getAttribute("data-sync-tone")).toBe("warning");
    expect(trigger()?.textContent).toContain("Offline · 2 pending");

    await mounted.rerender(<SyncStatusPill state={makeSyncState({ pendingCount: 4 })} />);
    expect(trigger()?.getAttribute("data-sync-tone")).toBe("warning");
    expect(trigger()?.textContent).toContain("4 pending");

    await mounted.rerender(
      <SyncStatusPill state={makeSyncState({ phase: "paused_session_expired" })} />,
    );
    expect(trigger()?.getAttribute("data-sync-tone")).toBe("warning");
    expect(trigger()?.textContent).toContain("Session expired");

    await mounted.rerender(<SyncStatusPill state={makeSyncState({ phase: "revoked" })} />);
    expect(trigger()?.getAttribute("data-sync-tone")).toBe("destructive");
    expect(trigger()?.textContent).toContain("Token revoked");

    await mounted.rerender(
      <SyncStatusPill state={makeSyncState({ phase: "degraded_quota", quotaDegradedLevel: 2 })} />,
    );
    expect(trigger()?.getAttribute("data-sync-tone")).toBe("warning");
    expect(trigger()?.textContent).toContain("Storage degraded L2");

    let syncClicked = 0;
    let conflictsClicked = 0;
    let exportClicked = 0;
    let settingsClicked = 0;

    await mounted.rerender(
      <SyncStatusPill
        onExportEscapeZip={() => {
          exportClicked += 1;
        }}
        onOpenConflicts={() => {
          conflictsClicked += 1;
        }}
        onOpenSyncSettings={() => {
          settingsClicked += 1;
        }}
        onSyncNow={() => {
          syncClicked += 1;
        }}
        state={makeSyncState({
          pendingCount: 3,
          conflictCount: 2,
          deadLetterCount: 1,
          pendingBlobCount: 1,
          isLeader: false,
        })}
      />,
    );
    expect(trigger()?.getAttribute("data-sync-tone")).toBe("destructive");
    expect(trigger()?.textContent).toContain("2 conflict(s)");

    await act(async () => {
      trigger()!.click();
      await Promise.resolve();
    });
    await flushUi(4);

    const popover = document.body.querySelector<HTMLElement>('[data-testid="sync-status-popover"]');
    expect(popover).not.toBeNull();
    expect(popover!.textContent).toContain("Follower Tab");
    expect(popover!.textContent).toContain("Resolve conflicts (2)");

    const buttons = Array.from(popover!.querySelectorAll<HTMLButtonElement>("button"));
    const syncBtn = buttons.find((b) => b.textContent?.includes("Sync now"));
    const resolveBtn = buttons.find((b) => b.textContent?.includes("Resolve conflicts"));
    const exportBtn = buttons.find((b) => b.textContent?.includes("Export escape bundle"));
    const settingsBtn = buttons.find((b) => b.textContent?.includes("Open Sync Settings"));

    await act(async () => {
      syncBtn?.click();
      resolveBtn?.click();
      exportBtn?.click();
      settingsBtn?.click();
      await Promise.resolve();
    });
    expect(syncClicked).toBe(1);
    expect(conflictsClicked).toBe(1);
    expect(exportClicked).toBe(1);
    expect(settingsClicked).toBe(1);
  });

  it("AutoMergeReviewBanner renders persistent merge diff, orphaned highlight warning, rollback/dismiss actions, and OrphanedHighlightBadge", async () => {
    const reviews: AutoMergeReviewRecord[] = [
      {
        id: "rev_merge_1",
        documentId: asDocumentId("doc_alpha"),
        baseVersion: 4,
        mergedVersion: 5,
        baseContentMarkdown: "# Title\n\nOriginal line\nKeep line\n",
        mergedContentMarkdown: "# Title\n\nAgent merged line\nKeep line\n",
        orphanedHighlightIds: [asHighlightId("hl_orphan_1"), asHighlightId("hl_orphan_2")],
        mergedAt: WEB_TEST_ISO,
        dismissed: false,
      },
    ];

    const rolledBack: string[] = [];
    const dismissed: string[] = [];

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(
      <div>
        <AutoMergeReviewBanner
          onDismiss={(id) => {
            dismissed.push(id);
          }}
          onRollback={(id) => {
            rolledBack.push(id);
          }}
          reviews={reviews}
        />
        <OrphanedHighlightBadge />
      </div>,
      { container },
    );
    await flushUi(3);

    const banner = container.querySelector<HTMLElement>('[data-testid="auto-merge-review-banner"]');
    expect(banner).not.toBeNull();
    expect(banner!.textContent).toContain("v4 → v5");
    expect(banner!.textContent).toContain("2 orphaned highlight(s)");
    expect(
      container.querySelector('[data-testid="merge-orphaned-highlights-hint"]'),
    ).not.toBeNull();

    const orphanBadge = container.querySelector<HTMLElement>('[data-testid="orphaned-highlight-badge"]');
    expect(orphanBadge).not.toBeNull();
    expect(orphanBadge!.textContent).toContain("Orphaned");
    expect(orphanBadge!.getAttribute("title")).toBeTruthy();

    expect(container.querySelector('[data-testid="auto-merge-diff-viewer"]')).toBeNull();

    const viewDiffBtn = Array.from(banner!.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("View Diff"),
    );
    expect(viewDiffBtn).toBeDefined();

    await act(async () => {
      viewDiffBtn!.click();
      await Promise.resolve();
    });
    await flushUi(2);

    const diffViewer = container.querySelector<HTMLElement>('[data-testid="auto-merge-diff-viewer"]');
    expect(diffViewer).not.toBeNull();
    expect(diffViewer!.textContent).toContain("-Original line");
    expect(diffViewer!.textContent).toContain("+Agent merged line");

    const rollbackBtn = Array.from(banner!.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("Roll back merge"),
    );
    const dismissBtn = Array.from(banner!.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("Dismiss"),
    );

    await act(async () => {
      rollbackBtn!.click();
      dismissBtn!.click();
      await Promise.resolve();
    });
    expect(rolledBack).toEqual(["rev_merge_1"]);
    expect(dismissed).toEqual(["rev_merge_1"]);

    await mounted.rerender(
      <AutoMergeReviewBanner
        onDismiss={() => {}}
        onRollback={() => {}}
        reviews={[{ ...reviews[0]!, dismissed: true }]}
      />,
    );
    expect(container.querySelector('[data-testid="auto-merge-review-banner"]')).toBeNull();
  });

  it("ConflictResolutionDrawer renders responsive grid and invokes Keep Local, Accept Server, Manual Merge, and Duplicate as New", async () => {
    const conflicts: OutboxMutationRecord[] = [
      makeConflictMutation("mut_c_1", "doc_one"),
      makeConflictMutation("mut_c_2", "doc_two"),
    ];

    const keepLocalCalls: string[] = [];
    const acceptServerCalls: string[] = [];
    const manualMergeCalls: Array<{ readonly id: string; readonly md: string }> = [];
    const duplicateCalls: string[] = [];

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(
      <ConflictResolutionDrawer
        conflicts={conflicts}
        documentTitles={{ doc_one: "Architecture Notes", doc_two: "Second Doc" }}
        onAcceptServer={(id) => {
          acceptServerCalls.push(id);
        }}
        onDuplicateAsNew={(id) => {
          duplicateCalls.push(id);
        }}
        onKeepLocal={(id) => {
          keepLocalCalls.push(id);
        }}
        onManualMerge={(id, md) => {
          manualMergeCalls.push({ id, md });
        }}
        onOpenChange={() => {}}
        open={true}
      />,
      { container },
    );
    await flushUi(5);

    const drawer = document.body.querySelector<HTMLElement>('[data-testid="conflict-resolution-drawer"]');
    expect(drawer).not.toBeNull();
    expect(drawer!.className).toContain("overflow-x-hidden");
    expect(drawer!.textContent).toContain("Architecture Notes");
    expect(drawer!.textContent).toContain("1 / 2");
    expect(drawer!.textContent).toContain("duplicateOf");

    const grid = drawer!.querySelector<HTMLElement>('[data-testid="conflict-comparison-grid"]');
    expect(grid).not.toBeNull();
    expect(grid!.className).toContain("grid-cols-1");
    expect(grid!.className).toContain("md:grid-cols-2");
    expect(grid!.className).toContain("min-w-0");

    const buttons = () => Array.from(drawer!.querySelectorAll<HTMLButtonElement>("button"));
    await act(async () => {
      buttons().find((b) => b.textContent?.includes("Keep local"))?.click();
      buttons().find((b) => b.textContent?.includes("Accept server"))?.click();
      buttons().find((b) => b.textContent?.includes("Save as duplicate"))?.click();
      await Promise.resolve();
    });
    expect(keepLocalCalls).toEqual(["mut_c_1"]);
    expect(acceptServerCalls).toEqual(["mut_c_1"]);
    expect(duplicateCalls).toEqual(["mut_c_1"]);

    await act(async () => {
      buttons().find((b) => b.textContent?.includes("Manual merge"))?.click();
      await Promise.resolve();
    });
    await flushUi(2);

    const textarea = drawer!.querySelector<HTMLTextAreaElement>('[data-testid="conflict-manual-textarea"]');
    expect(textarea).not.toBeNull();
    expect(textarea!.value).toContain("Local offline paragraph edit.");
    expect(textarea!.value).toContain("Latest server paragraph edit.");

    await act(async () => {
      setTextareaValue(textarea!, "# Combined Final Markdown");
      await Promise.resolve();
    });
    await act(async () => {
      buttons().find((b) => b.textContent?.includes("Save manual merge"))?.click();
      await Promise.resolve();
    });
    expect(manualMergeCalls).toEqual([{ id: "mut_c_1", md: "# Combined Final Markdown" }]);

    // Advance to second conflict item
    const nextBtn = drawer!.querySelector<HTMLButtonElement>('button[aria-label="Next conflict"]');
    expect(nextBtn).not.toBeNull();
    await act(async () => {
      nextBtn!.click();
      await Promise.resolve();
    });
    await flushUi(2);
    expect(drawer!.textContent).toContain("2 / 2");
    expect(drawer!.textContent).toContain("Second Doc");
  });

  it("SyncGuardBanners cover SESSION_EXPIRED, TOKEN_REVOKED, PWA update, Safari ITP, Quota L1-L3, Domain Migration & Account Switch 3-way guard", async () => {
    let reLoginCount = 0;
    let escapeCount = 0;
    let pwaUpdateCount = 0;
    let pwaLaterCount = 0;
    let itpDismissCount = 0;
    let migrateCount = 0;
    let migrateIgnoreCount = 0;
    let switchSyncCount = 0;
    let switchExportCount = 0;
    let switchDiscardCount = 0;

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(
      <div className="flex flex-col gap-2">
        <AuthSyncBanner
          action={{ kind: "session_expired", message: "401 SESSION_EXPIRED" }}
          onSignInToResume={() => {
            reLoginCount += 1;
          }}
        />
        <AuthSyncBanner
          action={{ kind: "token_revoked", message: "401 TOKEN_REVOKED" }}
          onExportEscapeZip={() => {
            escapeCount += 1;
          }}
        />
        <PwaUpdatePromptBanner
          hasPendingOrDirty={true}
          onDismissLater={() => {
            pwaLaterCount += 1;
          }}
          onUpdateSafely={() => {
            pwaUpdateCount += 1;
          }}
          updateAvailable={true}
        />
        <SafariItpNoticeBanner
          hasPendingOutbox={true}
          onDismiss={() => {
            itpDismissCount += 1;
          }}
          onExportEscapeZip={() => {
            escapeCount += 1;
          }}
          showSafariItpNotice={true}
        />
        <QuotaDegradedBanner quotaDegradedLevel={1} />
        <QuotaDegradedBanner quotaDegradedLevel={2} />
        <QuotaDegradedBanner quotaDegradedLevel={3} />
        <DomainMigrationBanner
          domainMigration={{
            migrated: true,
            previousOrigin: "https://old.inkade.app",
            nextOrigin: "https://new.inkade.app",
          }}
          onIgnore={() => {
            migrateIgnoreCount += 1;
          }}
          onMigrateQueue={() => {
            migrateCount += 1;
          }}
        />
        <AccountSwitchGuardDialog
          guard={{ blocked: true, pendingCount: 3, deadLetterCount: 1, pendingBlobCount: 2 }}
          onDiscardAndSwitch={() => {
            switchDiscardCount += 1;
          }}
          onExportEscapeBundle={() => {
            switchExportCount += 1;
          }}
          onOpenChange={() => {}}
          onSyncFirst={() => {
            switchSyncCount += 1;
          }}
          open={true}
        />
      </div>,
      { container },
    );
    await flushUi(5);

    const expiredBanner = container.querySelector<HTMLElement>('[data-testid="auth-sync-expired-banner"]');
    const revokedBanner = container.querySelector<HTMLElement>('[data-testid="auth-sync-revoked-banner"]');
    const pwaBanner = container.querySelector<HTMLElement>('[data-testid="pwa-update-prompt-banner"]');
    const itpBanner = container.querySelector<HTMLElement>('[data-testid="safari-itp-notice-banner"]');
    const quotaBanners = container.querySelectorAll<HTMLElement>('[data-testid="quota-degraded-banner"]');
    expect(quotaBanners.length).toBe(3);
    expect(quotaBanners[0]?.textContent).toContain("L1");
    expect(quotaBanners[0]?.textContent).toContain("Attachment caches were trimmed");
    expect(quotaBanners[1]?.textContent).toContain("L2");
    expect(quotaBanners[1]?.textContent).toContain("Local search index shards were trimmed");
    expect(quotaBanners[2]?.textContent).toContain("L3");
    expect(quotaBanners[2]?.textContent).toContain("never auto-deleted");
    const domainBanner = container.querySelector<HTMLElement>('[data-testid="domain-migration-banner"]');
    const switchDialog = document.body.querySelector<HTMLElement>('[data-testid="account-switch-guard-dialog"]');

    expect(expiredBanner?.getAttribute("data-tone")).toBe("warning");
    expect(revokedBanner?.getAttribute("data-tone")).toBe("danger");
    expect(pwaBanner?.textContent).toContain("flush the outbox safely");
    expect(itpBanner?.textContent).toContain("7 days");
    expect(domainBanner?.textContent).toContain("https://old.inkade.app");
    expect(domainBanner?.textContent).toContain("https://new.inkade.app");
    expect(switchDialog?.textContent).toContain("3 pending");

    await act(async () => {
      expiredBanner?.querySelector<HTMLButtonElement>("button")?.click();
      revokedBanner?.querySelector<HTMLButtonElement>("button")?.click();
      Array.from(pwaBanner?.querySelectorAll<HTMLButtonElement>("button") ?? []).forEach((b) =>
        b.click(),
      );
      itpBanner?.querySelector<HTMLButtonElement>('button[aria-label="Dismiss Safari notice"]')?.click();
      Array.from(domainBanner?.querySelectorAll<HTMLButtonElement>("button") ?? []).forEach((b) =>
        b.click(),
      );
      Array.from(switchDialog?.querySelectorAll<HTMLButtonElement>("button") ?? [])
        .filter(
          (b) =>
            b.textContent?.includes("Sync first") ||
            b.textContent?.includes("Export escape bundle") ||
            b.textContent?.includes("Discard & switch"),
        )
        .forEach((b) => b.click());
      await Promise.resolve();
    });

    expect(reLoginCount).toBe(1);
    expect(escapeCount).toBe(1);
    expect(pwaUpdateCount).toBe(1);
    expect(pwaLaterCount).toBe(1);
    expect(itpDismissCount).toBe(1);
    expect(migrateCount).toBe(1);
    expect(migrateIgnoreCount).toBe(1);
    expect(switchSyncCount).toBe(1);
    expect(switchExportCount).toBe(1);
    expect(switchDiscardCount).toBe(1);
  });

  it("Truthful OfflineSyncSettings renders live state, 50-entry diagnostics, dead-letter actions, replica-only rebuild, and zero inkade-yjs strings", async () => {
    let persistCalls = 0;
    Object.defineProperty(globalThis.navigator, "storage", {
      configurable: true,
      value: {
        estimate: () => Promise.resolve({ usage: 1024 * 512, quota: 1024 * 1024 * 100 }),
        persisted: () => Promise.resolve(false),
        persist: () => {
          persistCalls += 1;
          return Promise.resolve(true);
        },
      },
    });

    const diagnostics: SyncDiagnosticEntry[] = Array.from({ length: 65 }, (_, idx) => ({
      id: `diag_${idx}`,
      timestamp: WEB_TEST_ISO,
      level: idx % 2 === 0 ? "info" : "warn",
      phase: "push",
      message: `Sync event entry #${idx + 1}`,
    }));

    const deadLetters: DeadLetterRecord[] = [
      {
        mutationId: "mut_dead_1",
        clientId: "cli_test_01",
        clientSeq: 9,
        partitionKey: "doc:doc_bad",
        dependsOn: [],
        op: {
          kind: "document.patch_meta",
          entityId: asDocumentId("doc_bad"),
          patch: { title: "Updated" },
        },
        errorCode: "FORBIDDEN",
        errorMessage: "Space access denied",
        failedAt: WEB_TEST_ISO,
        retryable: false,
      },
    ];

    const retried: string[] = [];
    const discarded: string[] = [];
    let rebuiltReplica = 0;
    let verifiedReplica = 0;
    let syncedNow = 0;
    let exportedEscape = 0;

    const buckets: StorageBucketsResponse = {
      articleCount: 4,
      outlineCount: 2,
      clipCount: 1,
      totalDocumentCount: 7,
      trashedDocumentCount: 0,
      indexedCount: 7,
      attachmentCount: 2,
      attachmentBytes: 2048,
      contentBytes: 4096,
      totalUsedBytes: 6144,
      quotaLimitBytes: 1024 * 1024,
      usedRatio: 6144 / (1024 * 1024),
      remainingPercent: 99.4,
      buckets: [
        { key: "articles", count: 4, bytes: 2560 },
        { key: "outlines", count: 2, bytes: 1024 },
        { key: "clips", count: 1, bytes: 512 },
        { key: "attachments", count: 2, bytes: 2048 },
      ],
    };

    const client = createTestInkadeClient((input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/workspace/storage-buckets")) {
        return Promise.resolve(
          new Response(JSON.stringify(buckets), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(
      <OfflineSyncSettings
        syncProps={{
          state: makeSyncState({
            namespace: "ns_truthful_99",
            syncEpoch: "ep_99",
            lastSeq: 128,
            pendingCount: 2,
            deadLetterCount: 1,
          }),
          deadLetters,
          diagnostics,
          onSyncNow: () => {
            syncedNow += 1;
          },
          onVerifyAndRepair: () => {
            verifiedReplica += 1;
          },
          onExportEscapeZip: () => {
            exportedEscape += 1;
          },
          onRetryDeadLetter: (id) => {
            retried.push(id);
          },
          onDiscardDeadLetter: (id) => {
            discarded.push(id);
          },
          onRebuildReplicaOnly: () => {
            rebuiltReplica += 1;
          },
        }}
      />,
      { container, client },
    );
    await flushUi(8);

    expect(container.textContent).not.toContain("inkade-yjs:");
    expect(container.textContent).not.toContain("Yjs");
    expect(container.querySelector('[data-testid="sync-engine-namespace"]')?.textContent).toBe(
      "ns_truthful_99",
    );
    expect(container.querySelector('[data-testid="sync-engine-seq"]')?.textContent).toContain(
      "ep_99 · seq #128",
    );

    const logPre = container.querySelector<HTMLElement>('[data-testid="sync-diagnostics-log"]');
    expect(logPre).not.toBeNull();
    const logLines = (logPre!.textContent ?? "").split("\n").filter(Boolean);
    expect(logLines.length).toBe(50);
    expect(logPre!.textContent).toContain("Sync event entry #65");
    expect(logPre!.textContent).not.toContain("Sync event entry #10\n");

    const allButtons = Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
    await act(async () => {
      allButtons.find((b) => b.textContent?.includes("Request persistence"))?.click();
      allButtons.find((b) => b.textContent?.includes("Sync now"))?.click();
      allButtons.find((b) => b.textContent?.includes("Verify & repair replica"))?.click();
      allButtons.find((b) => b.textContent?.includes("Export escape bundle"))?.click();
      await Promise.resolve();
    });
    await flushUi(4);

    expect(persistCalls).toBe(1);
    expect(syncedNow).toBe(1);
    expect(verifiedReplica).toBe(1);
    expect(exportedEscape).toBe(1);

    // Dead letters ship collapsed by spec: the retry/discard affordances must not exist until the
    // section is really opened, so a hidden-but-present button cannot make this test vacuous.
    const deadLetterToggle = container.querySelector<HTMLElement>(
      '[data-testid="sync-dead-letters-toggle"]',
    );
    expect(deadLetterToggle).not.toBeNull();
    expect(deadLetterToggle!.closest('[data-slot="root"]')?.getAttribute("data-state")).toBe(
      "closed",
    );
    expect(findButton(container, (label) => label === "Retry")).toBeUndefined();
    expect(findButton(container, (label) => label === "Discard")).toBeUndefined();

    await act(async () => {
      deadLetterToggle!.click();
      await Promise.resolve();
    });
    await flushUi(6);

    const retryBtn = findButton(container, (label) => label === "Retry");
    const discardBtn = findButton(container, (label) => label === "Discard");
    expect(retryBtn).toBeDefined();
    expect(discardBtn).toBeDefined();
    await act(async () => {
      retryBtn!.click();
      discardBtn!.click();
      await Promise.resolve();
    });
    await flushUi(4);

    expect(retried).toEqual(["mut_dead_1"]);
    expect(discarded).toEqual(["mut_dead_1"]);

    // Replica rebuild is a standard ConfirmActionDialog now; no hold-to-confirm control remains.
    expect(container.querySelector('button[data-slot="hold-confirm-button"]')).toBeNull();
    const rebuildBtn = findButton(container, (label) => label.includes("Rebuild replica now"));
    expect(rebuildBtn).toBeDefined();
    await act(async () => {
      rebuildBtn!.click();
      await Promise.resolve();
    });
    await flushUi(6);

    const rebuildDialog = document.body.querySelector<HTMLElement>(
      '[data-testid="sync-rebuild-confirm"]',
    );
    expect(rebuildDialog).not.toBeNull();
    expect(rebuildDialog!.textContent).toContain("Rebuild offline replica?");
    const confirmRebuildBtn = findButton(rebuildDialog!, (label) =>
      label.includes("Rebuild replica"),
    );
    expect(confirmRebuildBtn).toBeDefined();
    await act(async () => {
      confirmRebuildBtn!.click();
      await Promise.resolve();
    });
    await flushUi(8);

    expect(rebuiltReplica).toBe(1);
    expect(logPre!.tabIndex).toBe(0);
  });

  it("SyncStatusPill never reports quiet Synced when lastError is non-null, and OfflineSyncSettings reports verify errors honestly", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const client = createTestInkadeClient((input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/workspace/storage-buckets")) {
        return Promise.resolve(
          new Response(JSON.stringify({ summary: { totalBytes: 0, totalObjects: 0 }, buckets: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
    });

    mounted = await renderWithApp(
      <div className="space-y-4">
        <SyncStatusPill state={makeSyncState({ phase: "idle", online: true, lastError: "429 Rate limited" })} />
        <OfflineSyncSettings
          syncProps={{
            state: makeSyncState({ namespace: "ns_honest", lastError: null }),
            deadLetters: [],
            diagnostics: [],
            onVerifyAndRepair: () => Promise.reject(new Error("429 cooldown active")),
          }}
        />
      </div>,
      { container, client },
    );
    await flushUi(6);

    const pill = container.querySelector<HTMLElement>('[data-testid="sync-status-pill"]');
    expect(pill?.dataset.syncQuiet).toBe("false");
    expect(pill?.dataset.syncTone).toBe("warning");
    expect(pill?.textContent).not.toContain("Synced");
    expect(pill?.textContent).not.toContain("已同步");

    const verifyBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("Verify & repair replica"),
    );
    expect(verifyBtn).toBeDefined();
    await act(async () => {
      verifyBtn!.click();
      await Promise.resolve();
    });
    await flushUi(4);

    // Must NOT display the green verified status banner when verification rejected.
    expect(container.querySelector('[role="status"]')?.textContent ?? "").not.toContain(
      "Offline replica verification completed",
    );
  });

  it("WebSyncProvider mounts with referentially stable snapshots without React #185 update loops", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const client = createTestInkadeClient();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    let snapshotRefsMatch = false;
    let engineStateRefsMatch = false;
    let renderCount = 0;

    function Probe() {
      const ctx = useOptionalWebSyncContext();
      renderCount += 1;
      if (ctx) {
        const s1 = ctx.runtime.getSnapshot();
        const s2 = ctx.runtime.getSnapshot();
        snapshotRefsMatch = Object.is(s1, s2);
        const e1 = ctx.runtime.engine.getState();
        const e2 = ctx.runtime.engine.getState();
        engineStateRefsMatch = Object.is(e1, e2);
      }
      return (
        <div data-testid="web-sync-probe">
          {ctx?.snapshot.syncState.phase ?? "missing"}
        </div>
      );
    }

    mounted = await renderWithApp(
      <WebSyncProvider client={client} queryClient={queryClient}>
        <Probe />
      </WebSyncProvider>,
      { container, client },
    );
    await flushUi(6);

    expect(snapshotRefsMatch).toBe(true);
    expect(engineStateRefsMatch).toBe(true);
    expect(renderCount).toBeLessThan(10);
    expect(container.querySelector('[data-testid="web-sync-probe"]')?.textContent).toBeTruthy();
  });
});

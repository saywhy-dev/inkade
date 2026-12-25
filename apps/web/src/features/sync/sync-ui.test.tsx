import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { StorageBucketsResponse } from "@inkade/core";
import { asDocumentId, asEntityCommentId, asSpaceId, ENTITY_TYPE_MANIFEST_HASH, sha256Hex, SYNC_MAX_PROTOCOL_VERSION } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useLocalFirstCreateDocument,
  useSyncEngineSelector,
  useSyncEngineState,
} from "@inkade/client-runtime";
import { GlobalStatusBannerHost } from "../shell/GlobalStatusBannerHost.tsx";
import { resolveBannerContent } from "../shell/banner-content-resolver.tsx";
import { enUS } from "@inkade/i18n";
import {
  type AutoMergeReviewRecord,
  type DeadLetterRecord,
  MemoryOutboxStore,
  MemoryReplicaStore,
  type OutboxMutationRecord,
  type SyncDiagnosticEntry,
  type SyncEngineState,
} from "@inkade/sync-engine";
import { QueryClient } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useState } from "react";
import { AppShell } from "../../components/AppShell.tsx";
import { AuthGate } from "../../components/AuthGate.tsx";
import { resetInkadeClient } from "../../lib/api.ts";
import { resetPwaUpdateStateForTesting } from "../../lib/pwa-update.ts";
import { sessionConnectivityStore } from "../../lib/session-connectivity-store.ts";
import { clearCachedSessionSnapshot, clearSessionHintCookie } from "../../lib/session-snapshot.ts";
import { createWebSyncRuntime } from "../../lib/sync-runtime.ts";
import { OfflineSyncSettings } from "../../pages/settings/OfflineSyncSettings.tsx";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { createInMemorySqliteWorkerPortFactory } from "../../test-utils/sqlite-test-harness.ts";
import {
  ConnectedSyncStatusPill,
  SYNC_CONFLICT_RESOLVED_EVENT,
  type SyncConflictResolvedEventDetail,
  useWorkspaceSyncBannerActions,
} from "./WorkspaceSyncOverlays.tsx";
import { useDocumentEmergencyDraftLifecycle } from "../docs/useDocumentEmergencyDraftLifecycle.ts";
import {
  readWebArticleEmergencyDraft,
  writeWebArticleEmergencyDraft,
} from "../shell/web-draft-safety-store.ts";
import {
  readConflictedEmergencyDraftMarker,
  writeConflictedEmergencyDraftMarker,
} from "../docs/emergency-draft-markers.ts";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import {
  AuthSyncBanner,
  AutoMergeReviewBanner,
  ConflictResolutionDialog,
  DomainMigrationBanner,
  OrphanedHighlightBadge,
  ProtocolMismatchBanner,
  PwaUpdatePromptBanner,
  QuotaDegradedBanner,
  SafariItpNoticeBanner,
  SyncStatusPill,
  useWebSyncActions,
  useWebSyncSnapshot,
  WebSyncProvider,
} from "./index.ts";
import { SessionExitGuardDialog } from "./SessionExitGuardDialog.tsx";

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
    droppedLegacyMutationsCount: 0,
    protocolMismatchBlocked: false,
    blockedReason: null,
    protocolMismatch: null,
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
      op: "prose.patch",
      documentId: asDocumentId(docId),
      baseVersion: 3,
      baseContentSha256: sha256Hex("base"),
      contentMarkdown: localContent,
      contentSha256: sha256Hex(localContent),
      referencedAttachmentIds: [],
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
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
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
    sessionConnectivityStore.resetForTests();
    resetPwaUpdateStateForTesting();
    clearCachedSessionSnapshot();
    clearSessionHintCookie();
    resetInkadeClient();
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
    expect(trigger()?.getAttribute("data-touch-expand")).toBe("true");
    expect(trigger()?.textContent).toBe("");
    expect(trigger()?.className).not.toContain("opacity-40");
    expect(trigger()?.className).toContain("text-muted-foreground");
    expect(trigger()?.querySelector(".bg-success")).toBeNull();
    expect(trigger()?.querySelector("span.rounded-full")).toBeNull();
    expect(trigger()?.querySelector("svg")).not.toBeNull();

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

    // F-P2-17: in-flight mutations must never report quiet/synced
    await mounted.rerender(<SyncStatusPill state={makeSyncState({ pendingCount: 0, inFlightCount: 2 })} />);
    expect(trigger()?.getAttribute("data-sync-quiet")).toBe("false");
    expect(trigger()?.getAttribute("data-sync-tone")).toBe("warning");
    expect(trigger()?.textContent).toContain("2 pending");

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
    expect(trigger()?.textContent).toContain("2 conflicts");

    await act(async () => {
      trigger()!.click();
      await Promise.resolve();
    });
    await flushUi(4);

    const popover = document.body.querySelector<HTMLElement>('[data-testid="sync-status-popover"]');
    expect(popover).not.toBeNull();
    expect(popover!.textContent).toContain("Follower Tab");
    expect(popover!.textContent).toContain("Resolve conflicts (2)");
    // Outcome-oriented primary summary; internal Outbox/DeadLetter/Blob counters live inside collapsible diagnostics.
    expect(popover!.textContent).toContain("2 edit conflicts need review");
    expect(popover!.textContent).toContain("3 local edits waiting to sync");
    expect(popover!.textContent).toContain("1 attachments uploading in background");
    const diagnosticsDetails = popover!.querySelector<HTMLDetailsElement>('[data-testid="sync-pill-diagnostics"]');
    expect(diagnosticsDetails).not.toBeNull();
    expect(diagnosticsDetails!.open).toBe(false);
    expect(diagnosticsDetails!.textContent).toContain("Pending outbox");
    expect(diagnosticsDetails!.textContent).toContain("Dead letters");
    expect(diagnosticsDetails!.textContent).toContain("Pending blobs");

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
        orphanedCommentIds: [asEntityCommentId("cmt_orphan_1"), asEntityCommentId("cmt_orphan_2")],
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
    expect(banner!.textContent).toContain("2 orphaned highlights");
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

  it("ConflictResolutionDialog renders responsive grid and invokes Keep Local, Accept Server, Manual Merge, and Duplicate as New", async () => {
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
      <ConflictResolutionDialog
        conflicts={conflicts}
        documentIdentities={{
          mut_c_1: {
            mutationId: "mut_c_1",
            entityId: "doc_one",
            title: "Architecture Notes",
            kind: "article",
            spaceId: asSpaceId("spc_architecture"),
            spaceName: "Architecture",
            diff: { additions: 1, deletions: 1, changedSections: 1 },
          },
          mut_c_2: {
            mutationId: "mut_c_2",
            entityId: "doc_two",
            title: "Second Doc",
            kind: "article",
            spaceId: asSpaceId("spc_second"),
            spaceName: "Second Space",
            diff: { additions: 2, deletions: 2, changedSections: 1 },
          },
        }}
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

    const drawer = document.body.querySelector<HTMLElement>('[data-testid="conflict-resolution-dialog"]');
    expect(drawer).not.toBeNull();
    expect(drawer!.className).toContain("overflow-x-hidden");
    expect(drawer!.textContent).toContain("Architecture Notes");
    expect(drawer!.textContent).toContain("1 / 2");
    expect(drawer!.textContent).toContain("Save as duplicate");
    expect(drawer!.textContent).not.toContain("duplicateOf");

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
        <SessionExitGuardDialog
          backupVerified={false}
          discardConfirmed={true}
          onCancel={() => {}}
          onConfirmDiscard={() => {
            switchDiscardCount += 1;
          }}
          onDiscardConfirmedChange={() => {}}
          onExportBackup={() => {
            switchExportCount += 1;
          }}
          onOpenChange={() => {}}
          onSyncAndExit={() => {
            switchSyncCount += 1;
          }}
          open={true}
          phase="blocked"
          report={{
            blocked: true,
            checkedAt: WEB_TEST_ISO,
            generation: 1,
            failedNamespaces: [],
            fingerprint: "pending:3,dead:1,att:2",
            namespaces: [],
            totals: {
              pending: 3,
              conflicts: 0,
              deadLetters: 1,
              attachments: 2,
              mergeReviews: 0,
              blockedDependencies: 0,
              localDrafts: 0,
              createQueueItems: 0,
              inspectionErrors: 0,
              all: 6,
            },
          }}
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
    const switchDialog = document.body.querySelector<HTMLElement>('[data-testid="session-exit-guard-dialog"]');

    expect(expiredBanner?.getAttribute("data-tone")).toBe("warning");
    expect(revokedBanner?.getAttribute("data-tone")).toBe("danger");
    const revokedExportBtn = revokedBanner?.querySelector<HTMLButtonElement>("button");
    expect(revokedExportBtn?.getAttribute("data-tone")).not.toBe("danger");
    expect(pwaBanner?.textContent).toContain("flush the outbox safely");
    expect(itpBanner?.textContent).toContain("7 days");
    expect(domainBanner?.textContent).toContain("https://old.inkade.app");
    expect(domainBanner?.textContent).toContain("https://new.inkade.app");
    expect(switchDialog?.textContent).toContain("3 queued");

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
      for (const testId of [
        "session-exit-guard-sync",
        "session-exit-guard-export",
        "session-exit-guard-discard",
      ]) {
        switchDialog?.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)?.click();
      }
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
          op: "object.patch",
          entityType: "document",
          entityId: asDocumentId("doc_bad"),
          patch: { title: "Updated" },
        },
        errorCode: "FORBIDDEN",
        errorMessage: "Space access denied",
        failedAt: WEB_TEST_ISO,
        retryable: true,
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
      await Promise.resolve();
    });
    await flushUi(4);

    // Secondary sync actions live inside the unified row overflow menu (`More actions`).
    const moreActionsBtn = container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]');
    expect(moreActionsBtn).not.toBeNull();
    await act(async () => {
      moreActionsBtn!.click();
      await Promise.resolve();
    });
    await flushUi(4);
    const verifyMenuItem = Array.from(
      document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ).find((item) => item.textContent?.includes("Verify & repair replica"));
    expect(verifyMenuItem).toBeDefined();
    await act(async () => {
      verifyMenuItem!.click();
      await Promise.resolve();
    });
    await flushUi(4);

    await act(async () => {
      moreActionsBtn!.click();
      await Promise.resolve();
    });
    await flushUi(4);
    const exportMenuItem = Array.from(
      document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ).find((item) => item.textContent?.includes("Export escape bundle"));
    expect(exportMenuItem).toBeDefined();
    await act(async () => {
      exportMenuItem!.click();
      await Promise.resolve();
    });
    await flushUi(4);

    expect(persistCalls).toBe(1);
    expect(syncedNow).toBe(1);
    expect(verifiedReplica).toBe(1);
    expect(exportedEscape).toBe(1);

    // When dead letters exist, the warning group surfaces them immediately with humanized copy + Retry / Discard actions.
    expect(container.textContent).toContain("You do not have permission to perform this action.");
    const deadLetterDetails = Array.from(container.querySelectorAll<HTMLDetailsElement>("details")).find((el) =>
      el.textContent?.includes("Space access denied"),
    );
    expect(deadLetterDetails).toBeDefined();
    expect(deadLetterDetails?.open).toBe(false);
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
    // Discard now routes through ConfirmActionDialog instead of deleting on a single click.
    expect(discarded).toEqual([]);
    const discardDialog = document.body.querySelector<HTMLElement>(
      '[data-testid="sync-dead-letter-discard-confirm"]',
    );
    expect(discardDialog).not.toBeNull();
    const confirmDiscardBtn = findButton(discardDialog!, (label) => label === "Discard");
    expect(confirmDiscardBtn).toBeDefined();
    await act(async () => {
      confirmDiscardBtn!.click();
      await Promise.resolve();
    });
    await flushUi(4);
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
    // S13 rebuild guard blocks destructive rebuild until pending data impact is acknowledged.
    expect(confirmRebuildBtn!.disabled).toBe(true);
    const guardAck = rebuildDialog!.querySelector<HTMLInputElement>(
      '[data-testid="sync-rebuild-guard-ack"]',
    );
    expect(guardAck).not.toBeNull();
    await act(async () => {
      guardAck!.click();
      await Promise.resolve();
    });
    await flushUi(4);
    expect(confirmRebuildBtn!.disabled).toBe(false);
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

    await act(async () => {
      pill?.click();
      await Promise.resolve();
    });
    await flushUi(3);
    const pillErrorSummary = document.body.querySelector<HTMLElement>('[data-testid="sync-pill-error-summary"]');
    expect(pillErrorSummary).not.toBeNull();
    expect(pillErrorSummary?.querySelector("p")?.textContent).toContain("Too many requests");
    expect(pillErrorSummary?.querySelector("details")?.open).toBe(false);
    expect(pillErrorSummary?.querySelector("details")?.textContent).toContain("429 Rate limited");

    // Without an escape-ZIP callback, Verify & repair renders as a direct button (no single-item "..." menu).
    expect(container.querySelector('button[aria-label="More actions"]')).toBeNull();
    const verifyBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Verify & repair replica"]',
    );
    expect(verifyBtn).not.toBeNull();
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
      const ctx = useWebSyncActions();
      const snapshotCtx = useWebSyncSnapshot();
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
          {snapshotCtx?.snapshot.syncState.phase ?? "missing"}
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

  it("WebSyncProvider bridges BOTH session_expired and token_revoked into sessionConnectivityStore without invalidating whoami on session_expired", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);

    let whoamiCalls = 0;
    let syncAuthFailure: "none" | "session_expired" | "token_revoked" = "session_expired";

    const client = createTestInkadeClient((input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) {
        whoamiCalls += 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              workspaceId: "ws_default",
              principalKind: "user",
              tokenId: null,
              tokenName: "",
              userId: "usr_sync_1",
              scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
              visibleSpaces: [],
              effectiveSummary: { permission: "write", allowedSpaceIds: "*", includeDescendants: true, tagAllowlist: null, allowedEntityTypes: null, denyHardDelete: false },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.includes("/api/v1/sync/") && syncAuthFailure !== "none") {
        const code = syncAuthFailure === "token_revoked" ? "TOKEN_REVOKED" : "SESSION_EXPIRED";
        return Promise.resolve(
          new Response(JSON.stringify({ error: { code, message: `${code} from sync` } }), {
            status: 401,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }),
      );
    });

    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      workspaceId: "ws_default",
      principalKind: "user",
      tokenId: null,
      tokenName: "",
      userId: "usr_sync_1",
      scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
      visibleSpaces: [],
      effectiveSummary: { permission: "write", allowedSpaceIds: "*", includeDescendants: true, tagAllowlist: null, allowedEntityTypes: null, denyHardDelete: false },
    });
    const whoamiQuery = queryClient.getQueryCache().find({ queryKey: inkadeQueryKeys.whoami() });
    expect(whoamiQuery).toBeDefined();

    let capturedCtx: ReturnType<typeof useWebSyncActions> = null;
    let capturedSnap: ReturnType<typeof useWebSyncSnapshot> = null;
    function Probe() {
      capturedCtx = useWebSyncActions();
      capturedSnap = useWebSyncSnapshot();
      return <div data-testid="sync-bridge-probe">{capturedSnap?.snapshot.syncState.phase ?? "none"}</div>;
    }

    mounted = await renderWithApp(
      <WebSyncProvider client={client} queryClient={queryClient}>
        <Probe />
      </WebSyncProvider>,
      { container, client, queryClient },
    );

    await waitForCondition(
      () => sessionConnectivityStore.getState().syncAuthAction?.kind === "session_expired",
      { label: "session_expired synced into sessionConnectivityStore" },
    );
    expect(sessionConnectivityStore.getState().phase).toBe("auth_expired");
    expect(whoamiQuery!.state.isInvalidated).toBe(false);
    expect(whoamiCalls).toBe(0);

    // Recover sync, then verify token_revoked DOES propagate AND invalidates whoami
    syncAuthFailure = "none";
    await act(async () => {
      await capturedCtx!.runtime.resumeAfterRelogin();
    });
    await waitForCondition(() => sessionConnectivityStore.getState().syncAuthAction === null, {
      label: "syncAuthAction cleared after resumeAfterRelogin",
    });

    syncAuthFailure = "token_revoked";
    await act(async () => {
      await capturedCtx!.triggerSyncNow().catch(() => undefined);
    });
    await waitForCondition(
      () => sessionConnectivityStore.getState().syncAuthAction?.kind === "token_revoked",
      { label: "token_revoked synced into sessionConnectivityStore" },
    );
    expect(sessionConnectivityStore.getState().phase).toBe("auth_revoked");
    expect(whoamiQuery!.state.isInvalidated).toBe(true);
  });

  it("Triple-Banner Prevention Regression: simultaneous authOfflineFallback + realtimeState=fatal + session_expired renders ONLY ONE auth_expired banner and supports in-place relogin", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const origScrollTo = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    window.scrollTo = () => {};

    let sessionExpired = false;
    let sseMode: "open" | "fatal" = "fatal";
    let sseOpenCount = 0;
    let signInCalls = 0;
    let whoamiCallsAfterRelogin = 0;
    let reloginCompleted = false;

    const whoamiPayload = {
      serverInstanceId: "srv_triple_1",
      workspaceId: "ws_default",
      principalKind: "user",
      tokenId: null,
      tokenName: "",
      userId: "usr_triple_1",
      scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
      visibleSpaces: [],
      effectiveSummary: { permission: "write", allowedSpaceIds: "*", includeDescendants: true, tagAllowlist: null, allowedEntityTypes: null, denyHardDelete: false },
    };

    const client = createTestInkadeClient((input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/session/boot")) {
        if (reloginCompleted) whoamiCallsAfterRelogin += 1;
        const bootstrap = {
          initialized: true,
          authMode: "better-auth",
          allowSignup: false,
          serverInstanceId: "srv_triple_1",
        };
        if (sessionExpired) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                bootstrap,
                authenticated: false,
                authStatus: "session_expired",
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              bootstrap,
              authenticated: true,
              authStatus: "authenticated",
              whoami: whoamiPayload,
              spaces: [],
              workspaceSummary: {
                inboxCount: 0,
                openTaskCount: 0,
                overdueTaskCount: 0,
                tagCount: 0,
                recentDocumentsCount: 0,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.includes("/api/v1/bootstrap")) {
        return Promise.resolve(
          new Response(JSON.stringify({ initialized: true, authMode: "better-auth", allowSignup: false }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.includes("/api/auth/sign-in/email")) {
        signInCalls += 1;
        sessionExpired = false;
        sseMode = "open";
        reloginCompleted = true;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              user: { id: "usr_triple_1", email: "alice@inkade.test", name: "Alice" },
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          ),
        );
      }
      if (url.includes("/api/v1/whoami")) {
        if (reloginCompleted) whoamiCallsAfterRelogin += 1;
        if (sessionExpired) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: { code: "SESSION_EXPIRED", message: "Expired" } }), {
              status: 401,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify(whoamiPayload), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.includes("/api/v1/events")) {
        sseOpenCount += 1;
        if (sseMode === "fatal") {
          return Promise.resolve(
            new Response(JSON.stringify({ error: { code: "FORBIDDEN", message: "SSE fatal" } }), {
              status: 403,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        return Promise.resolve(
          new Response(new ReadableStream(), {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          }),
        );
      }
      if (url.includes("/api/v1/sync/")) {
        if (sessionExpired) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: { code: "SESSION_EXPIRED", message: "Sync 401" } }), {
              status: 401,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        if (url.includes("/api/v1/sync/pull")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
                workspaceSchemaVersion: 1,
                entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
                serverInstanceId: "srv_triple_1",
                syncEpoch: "ep_1",
                serverCurrentSeq: 1,
                scopeHash: "scope_1",
                entries: [],
                hasMore: false,
                nextCursor: null,
                appliedSeq: 1,
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              syncEpoch: "ep_1",
              serverCurrentSeq: 1,
              results: [],
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          ),
        );
      }
      if (url.includes("/api/v1/spaces")) {
        return Promise.resolve(
          new Response(JSON.stringify({ spaces: [] }), { status: 200, headers: { "content-type": "application/json" } }),
        );
      }
      if (url.includes("/api/v1/saved-views")) {
        return Promise.resolve(
          new Response(JSON.stringify({ savedViews: [] }), { status: 200, headers: { "content-type": "application/json" } }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }),
      );
    });

    const queryClient = createTestQueryClient();
    let capturedSyncCtx: ReturnType<typeof useWebSyncActions> = null;

    function DraftDocumentPage() {
      const [draft, setDraft] = useState("Keep my unsaved draft!");
      capturedSyncCtx = useWebSyncActions();
      return (
        <div data-testid="doc-editor-page">
          <input
            aria-label="Draft content"
            data-testid="unsaved-draft-input"
            onChange={(e) => setDraft(e.target.value)}
            value={draft}
          />
        </div>
      );
    }

    const rootRoute = createRootRoute({
      component: () => (
        <AuthGate>
          <WebSyncProvider client={client} queryClient={queryClient}>
            <AppShell />
          </WebSyncProvider>
        </AuthGate>
      ),
    });
    const docRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/docs/$docId",
      component: DraftDocumentPage,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([docRoute]),
      history: createMemoryHistory({ initialEntries: ["/docs/doc_unsaved"] }),
    });

    try {
      mounted = await renderWithApp(<RouterProvider router={router} />, {
        container,
        client,
        queryClient,
      });

      await waitForCondition(
        () =>
          container.querySelector('[data-testid="doc-editor-page"]') !== null &&
          capturedSyncCtx !== null &&
          sessionConnectivityStore.getState().realtimeState === "fatal",
        { label: "shell mounted on /docs/doc_unsaved with SSE fatal" },
      );

      // Enqueue a local outbox mutation so we prove 100% outbox preservation across relogin
      await act(async () => {
        await capturedSyncCtx!.runtime.outboxStore.enqueue({
          mutationId: "mut_keep_1",
          clientId: "cli_1",
          clientSeq: 1,
          partitionKey: "doc:doc_unsaved",
          dependsOn: [],
          op: {
            op: "object.patch",
            entityType: "document",
            entityId: asDocumentId("doc_unsaved"),
            patch: { title: "Unsaved Local Title" },
          },
          status: "pending",
          retryCount: 0,
          nextRetryAt: 0,
          createdAt: WEB_TEST_ISO,
          updatedAt: WEB_TEST_ISO,
          groupId: null,
          derivedFromMutationId: null,
          sentContentSnapshot: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          conflictDetail: null,
        });
      });

      // Trigger all 3 failure signals simultaneously:
      // 1) realtimeState = "fatal" (already fatal from SSE)
      // 2) SyncEngine 401 SESSION_EXPIRED -> syncAuthAction = { kind: "session_expired" }
      // 3) authOfflineFallback = true
      sessionExpired = true;
      await act(async () => {
        await capturedSyncCtx!.triggerSyncNow().catch(() => undefined);
      });
      act(() => {
        sessionConnectivityStore.setAuthOfflineFallback(true);
      });

      await waitForCondition(
        () => {
          const state = sessionConnectivityStore.getState();
          return (
            state.authOfflineFallback &&
            state.syncAuthAction?.kind === "session_expired" &&
            container.querySelectorAll('[data-testid="global-status-banner"]').length === 1
          );
        },
        { label: "all 3 simultaneous failure signals active and collapsed to 1 global banner" },
      );

      // Assert Budget = 1: EXACTLY ONE banner, kind="auth_expired", zero legacy stacked banners
      const banners = container.querySelectorAll('[data-testid="global-status-banner"]');
      expect(banners.length).toBe(1);
      expect(banners[0]?.getAttribute("data-banner-kind")).toBe("auth_expired");
      expect(container.querySelector('[data-testid="auth-offline-banner"]')).toBeNull();
      expect(container.querySelector('[data-testid="auth-sync-expired-banner"]')).toBeNull();

      // Current route & unsaved draft & outbox stay 100% preserved
      expect(router.state.location.pathname).toBe("/docs/doc_unsaved");
      const draftInput = container.querySelector<HTMLInputElement>('[data-testid="unsaved-draft-input"]');
      expect(draftInput?.value).toBe("Keep my unsaved draft!");
      expect((await capturedSyncCtx!.runtime.outboxStore.listMutations({ status: "pending" })).length).toBe(1);

      const sseCountBeforeRelogin = sseOpenCount;

      // Click relogin action -> opens reauth-modal-dialog IN PLACE
      const reloginBtn = Array.from(banners[0]!.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent?.includes("Sign in & resume"),
      );
      expect(reloginBtn).toBeDefined();
      await act(async () => {
        reloginBtn!.click();
        await Promise.resolve();
      });

      const modal = await waitForCondition(
        () => document.body.querySelector<HTMLElement>('[data-testid="reauth-modal-dialog"]'),
        { label: "reauth-modal-dialog opened in place" },
      );
      const emailInput = await waitForCondition(
        () => modal.querySelector<HTMLInputElement>('input[type="email"]'),
        { label: "compact SignInView email input rendered inside reauth modal" },
      );
      const passwordInput = modal.querySelector<HTMLInputElement>('input[type="password"]')!;

      await act(async () => {
        const win = emailInput.ownerDocument.defaultView ?? window;
        const descriptor = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value");
        descriptor?.set?.call(emailInput, "alice@inkade.test");
        emailInput.dispatchEvent(new win.Event("input", { bubbles: true }));
        emailInput.dispatchEvent(new win.Event("change", { bubbles: true }));
        descriptor?.set?.call(passwordInput, "correct-horse-battery-staple");
        passwordInput.dispatchEvent(new win.Event("input", { bubbles: true }));
        passwordInput.dispatchEvent(new win.Event("change", { bubbles: true }));
        await Promise.resolve();
      });

      const submitBtn = modal.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      await act(async () => {
        submitBtn.click();
        await Promise.resolve();
      });

      await waitForCondition(
        () =>
          document.body.querySelector('[data-testid="reauth-modal-dialog"]') === null &&
          container.querySelectorAll('[data-testid="global-status-banner"]').length === 0 &&
          sessionConnectivityStore.getState().phase === "online",
        { label: "in-place relogin succeeded, closed modal, cleared banner, and restored online phase" },
      );

      expect(signInCalls).toBe(1);
      expect(whoamiCallsAfterRelogin).toBeGreaterThanOrEqual(1);
      expect(sseOpenCount).toBeGreaterThan(sseCountBeforeRelogin);
      expect(router.state.location.pathname).toBe("/docs/doc_unsaved");
      expect(
        container.querySelector<HTMLInputElement>('[data-testid="unsaved-draft-input"]')?.value,
      ).toBe("Keep my unsaved draft!");
      // Outbox was preserved through 401 and resumed cleanly after relogin
      expect(capturedSyncCtx!.runtime.getSnapshot().authAction).toBeNull();
    } finally {
      if (origScrollTo) Object.defineProperty(globalThis, "scrollTo", origScrollTo);
      else delete (globalThis as Record<string, unknown>).scrollTo;
    }
  });

  it("D5 Fail-Closed Guard: surfaces protocolMismatchBlocked without quiet idle or legacy auto-drop and wires escape/recheck/confirmDiscard", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    let escaped = 0;
    let rechecked = 0;
    let confirmedDiscard = 0;

    mounted = await renderWithApp(
      <div className="flex flex-col gap-3">
        <SyncStatusPill
          onExportEscapeZip={() => {
            escaped += 1;
          }}
          onSyncNow={() => undefined}
          state={makeSyncState({
            phase: "idle",
            online: true,
            pendingCount: 0,
            protocolMismatchBlocked: true,
            blockedReason: "legacy_outbox_mutations",
            droppedLegacyMutationsCount: 0,
          })}
        />
        <ProtocolMismatchBanner
          blocked
          blockedReason="legacy_outbox_mutations"
          onConfirmDiscardAndReset={() => {
            confirmedDiscard += 1;
          }}
          onExportEscapeZip={() => {
            escaped += 1;
          }}
          onRecheck={() => {
            rechecked += 1;
          }}
        />
      </div>,
      { container },
    );
    await flushUi(3);

    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="sync-status-pill"]');
    expect(trigger?.getAttribute("data-sync-quiet")).toBe("false");
    expect(trigger?.getAttribute("data-sync-tone")).toBe("destructive");
    expect(trigger?.getAttribute("aria-label")).not.toContain("legacy_outbox_mutations");
    expect(trigger?.getAttribute("aria-label")).toContain("protocol or version mismatch");

    const mismatchBanner = container.querySelector('[data-testid="sync-protocol-mismatch-banner"]');
    expect(mismatchBanner).not.toBeNull();
    const mismatchExportBtn = findButton(mismatchBanner!, (label) => label.includes("Export escape bundle"));
    const mismatchDiscardBtn = findButton(mismatchBanner!, (label) => label.includes("Rebuild replica"));
    expect(mismatchExportBtn?.getAttribute("data-tone")).not.toBe("danger");
    expect(mismatchDiscardBtn?.getAttribute("data-tone")).toBe("danger");
    expect(mismatchBanner?.querySelector('[data-slot="copy-button"]')).not.toBeNull();
    expect(mismatchBanner?.textContent).toContain("legacy_outbox_mutations");
    expect(mismatchBanner?.textContent).toContain("Sync protocol version mismatch");
    expect(mismatchBanner?.textContent).toContain("Pending local changes are preserved intact");
    expect(container.querySelector('[data-testid="sync-dropped-legacy-banner"]')).toBeNull();

    await act(async () => {
      trigger?.click();
      await Promise.resolve();
    });
    await flushUi(3);

    const popover = document.body.querySelector<HTMLElement>('[data-testid="sync-status-popover"]');
    expect(popover).not.toBeNull();
    const syncNowBtn = Array.from(popover!.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("Sync now"),
    );
    expect(syncNowBtn?.disabled).toBe(true);
    const pillExportBtn = Array.from(popover!.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("Export escape bundle"),
    );
    expect(pillExportBtn).toBeDefined();

    await act(async () => {
      findButton(mismatchBanner!, (label) => label.includes("Export escape bundle"))?.click();
      findButton(mismatchBanner!, (label) => label.includes("Re-check protocol compatibility"))?.click();
      findButton(mismatchBanner!, (label) => label.includes("Rebuild replica"))?.click();
      await Promise.resolve();
    });
    expect(escaped).toBe(1);
    expect(rechecked).toBe(1);
    expect(confirmedDiscard).toBe(1);
  });

  it("WebSyncProvider exposes degraded state, OPFS lock recovery guidance, and online direct fallback when Worker start() fails", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);

    const origWorker = globalThis.Worker;
    const origNavigatorStorage = Object.getOwnPropertyDescriptor(globalThis.navigator, "storage");
    const origWindowWorker = Object.getOwnPropertyDescriptor(globalThis.window, "Worker");

    class FailingOpfsLockWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      postMessage(msg: unknown) {
        const req = msg as { readonly id: number; readonly kind: string };
        queueMicrotask(() => {
          this.onmessage?.({
            data: {
              id: req.id,
              ok: false,
              error: {
                name: "OpfsNamespaceLockedError",
                message: 'OPFS storage for namespace "ns_locked_ui" is held by another tab',
              },
            },
          } as MessageEvent);
        });
      }
      terminate() {}
    }

    Object.defineProperty(globalThis, "Worker", { configurable: true, writable: true, value: FailingOpfsLockWorker });
    Object.defineProperty(globalThis.window, "Worker", { configurable: true, writable: true, value: FailingOpfsLockWorker });
    Object.defineProperty(globalThis.navigator, "storage", {
      configurable: true,
      writable: true,
      value: {
        getDirectory: () => Promise.resolve({}),
      },
    });

    let createdRemoteCalls = 0;
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/v1/documents") && method === "POST") {
        createdRemoteCalls += 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              document: {
                id: asDocumentId("doc_direct_fallback_1"),
                workspaceId: "ws_1",
                spaceId: asSpaceId("spc_1"),
                kind: "article",
                visibility: "user",
                trustTier: "owner_authored",
                ownerAttestedAt: null,
                ownerAttestedBy: null,
                ownerAttestedHash: null,
                title: "Direct Online Doc",
                slug: "direct-online-doc",
                dailyDate: null,
                excerpt: "Direct",
                tags: [],
                version: 1,
                pinned: false,
                unreadAgentUpdate: false,
                lastEditedByType: "human",
                trashedAt: null,
                createdAt: WEB_TEST_ISO,
                updatedAt: WEB_TEST_ISO,
                contentMarkdown: "Direct body",
                contentText: "Direct body",
              },
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });

    const webSyncActionsBox: { current: ReturnType<typeof useWebSyncActions> } = { current: null };
    let capturedWebSyncSnap: ReturnType<typeof useWebSyncSnapshot> = null;
    let capturedSyncState: ReturnType<typeof useSyncEngineState> = null;
    let createMut: ReturnType<typeof useLocalFirstCreateDocument> | null = null;

    function ProbeChild() {
      webSyncActionsBox.current = useWebSyncActions();
      capturedWebSyncSnap = useWebSyncSnapshot();
      capturedSyncState = useSyncEngineState();
      createMut = useLocalFirstCreateDocument();
      const webSyncActions = webSyncActionsBox.current;
      return (
        <div>
          <GlobalStatusBannerHost onRetryConnection={() => webSyncActions?.retryStart()} />
          {webSyncActions && capturedWebSyncSnap ? (
            <SyncStatusPill
              degraded={capturedWebSyncSnap.snapshot.degradedState}
              onRetryStart={webSyncActions.retryStart}
              state={capturedWebSyncSnap.snapshot.syncState}
            />
          ) : null}
        </div>
      );
    }

    try {
      const queryClient = createTestQueryClient();
      mounted = await renderWithApp(
        <WebSyncProvider client={client} queryClient={queryClient}>
          <ProbeChild />
        </WebSyncProvider>,
        { container, client, queryClient },
      );

      await waitForCondition(
        () => Boolean(capturedWebSyncSnap?.snapshot.degradedState?.degraded),
        { label: "WebSyncProvider exposes degraded state on start() failure" },
      );

      expect(webSyncActionsBox.current?.isLocalStorageDegraded).toBe(true);
      expect(capturedWebSyncSnap!.snapshot.syncState.lastError).toContain("held by another tab");
      expect(capturedWebSyncSnap!.snapshot.degradedState.kind).toBe("opfs_locked");
      expect(capturedWebSyncSnap!.snapshot.degradedState.directOnlineFallback).toBe(true);
      // SyncEngineProvider must have degraded to null engine/stores so mutations use online direct API!
      expect(capturedSyncState).toBeNull();

      // sync_degraded is converged exclusively into SyncStatusPill (no duplicate top banner)
      expect(container.querySelector('[data-testid="global-status-banner"]')).toBeNull();

      const pill = container.querySelector<HTMLButtonElement>('[data-testid="sync-status-pill"]');
      expect(pill?.getAttribute("data-sync-quiet")).toBe("false");

      // Online direct fallback must succeed without touching broken SQLite worker
      const created = await createMut!.mutateAsync({
        spaceId: asSpaceId("spc_1"),
        kind: "article",
        title: "Direct Online Doc",
        contentMarkdown: "Direct body",
      });
      expect(createdRemoteCalls).toBe(1);
      expect(created.mutationId).toBeNull();
      expect(created.document.id).toBe(asDocumentId("doc_direct_fallback_1"));
    } finally {
      if (origWindowWorker) Object.defineProperty(globalThis.window, "Worker", origWindowWorker);
      else Reflect.deleteProperty(globalThis.window, "Worker");
      Object.defineProperty(globalThis, "Worker", { configurable: true, writable: true, value: origWorker });
      if (origNavigatorStorage) Object.defineProperty(globalThis.navigator, "storage", origNavigatorStorage);
    }
  });

  it("SyncEngineStatusCard uses degradedState.kind SSOT and exposes explicit Retry local storage action", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);

    const origWorker = globalThis.Worker;
    const origNavigatorStorage = Object.getOwnPropertyDescriptor(globalThis.navigator, "storage");
    const origWindowWorker = Object.getOwnPropertyDescriptor(globalThis.window, "Worker");
    const workerFactory = createInMemorySqliteWorkerPortFactory();
    let failAttempt = true;

    class RecoverableWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      private delegatePort: ReturnType<typeof workerFactory.createPort> | null = null;

      postMessage(msg: unknown) {
        if (failAttempt) {
          const req = msg as { readonly id: number; readonly kind: string };
          queueMicrotask(() => {
            this.onmessage?.({
              data: {
                id: req.id,
                ok: false,
                error: {
                  name: "Error",
                  message: "CompileError: WebAssembly.instantiate(): expected magic word 00 61 73 6d",
                },
              },
            } as MessageEvent);
          });
          return;
        }
        if (!this.delegatePort) {
          this.delegatePort = workerFactory.createPort();
          this.delegatePort.onmessage = (ev) => {
            this.onmessage?.({ data: ev.data } as MessageEvent);
          };
        }
        this.delegatePort.postMessage(msg);
      }
      terminate() {
        this.delegatePort?.close?.();
      }
    }

    Object.defineProperty(globalThis, "Worker", { configurable: true, writable: true, value: RecoverableWorker });
    Object.defineProperty(globalThis.window, "Worker", { configurable: true, writable: true, value: RecoverableWorker });
    Object.defineProperty(globalThis.navigator, "storage", {
      configurable: true,
      writable: true,
      value: {
        getDirectory: () => Promise.resolve({}),
      },
    });

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/workspace/storage-buckets")) {
        return Promise.resolve(
          new Response(JSON.stringify({ summary: { totalBytes: 0, totalObjects: 0 }, buckets: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });

    let capturedWebSync: ReturnType<typeof useWebSyncSnapshot> = null;
    function SettingsProbe() {
      capturedWebSync = useWebSyncSnapshot();
      return <OfflineSyncSettings />;
    }

    try {
      const queryClient = createTestQueryClient();
      mounted = await renderWithApp(
        <WebSyncProvider client={client} queryClient={queryClient}>
          <SettingsProbe />
        </WebSyncProvider>,
        { container, client, queryClient },
      );

      await waitForCondition(
        () => Boolean(capturedWebSync?.snapshot.degradedState?.degraded),
        { label: "degraded state surfaced in OfflineSyncSettings" },
      );
      await flushUi(4);

      expect(capturedWebSync!.snapshot.degradedState.kind).toBe("storage_init_failed");
      const hint = container.querySelector('[data-testid="sync-settings-degraded-hint"]');
      expect(hint).not.toBeNull();
      expect(hint?.textContent).toContain("Local SQLite offline storage failed to initialize");
      expect(container.textContent).toContain("Online direct mode");

      const retryBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
        b.textContent?.includes("Retry local storage"),
      );
      expect(retryBtn).toBeDefined();

      failAttempt = false;
      await act(async () => {
        retryBtn!.click();
        await Promise.resolve();
      });
      await waitForCondition(
        () => !capturedWebSync?.snapshot.degradedState?.degraded,
        { label: "OfflineSyncSettings Retry local storage recovers runtime" },
      );
      await flushUi(4);
      expect(container.querySelector('[data-testid="sync-settings-degraded-hint"]')).toBeNull();
    } finally {
      workerFactory.disposeAll();
      if (origWindowWorker) Object.defineProperty(globalThis.window, "Worker", origWindowWorker);
      else Reflect.deleteProperty(globalThis.window, "Worker");
      Object.defineProperty(globalThis, "Worker", { configurable: true, writable: true, value: origWorker });
      if (origNavigatorStorage) Object.defineProperty(globalThis.navigator, "storage", origNavigatorStorage);
    }
  });

  it("createWebSyncRuntime invalidates document & revisions caches on conflict resolution even with pending outbox and projects rollbackMergeReview immediately", async () => {
    const docConf = asDocumentId("doc_rt_conflict_cache");
    const docRollback = asDocumentId("doc_rt_rollback_proj");
    const invalidatedKeys: string[] = [];
    const client = createTestInkadeClient();
    const replicaStore = new MemoryReplicaStore("test_rt_conflict_cache");
    const outboxStore = new MemoryOutboxStore("test_rt_conflict_cache");

    const runtime = createWebSyncRuntime({
      client,
      embed: false,
      initialOnline: false,
      deferGlobalRegistrationUntilStart: true,
      storeFactory: () => ({ replicaStore, outboxStore }),
    });
    const detachSink = runtime.objectReplica.attachInvalidationSink({
      invalidateQueries: (opts) => {
        invalidatedKeys.push(JSON.stringify(opts.queryKey));
        return Promise.resolve();
      },
    });

    try {
      await runtime.replicaStore.applyEntriesMonotonic([
        {
          key: `document:${docConf}`,
          entityType: "document",
          entityId: docConf,
          spaceId: asSpaceId("spc_1"),
          scopeRootType: "document",
          scopeRootId: docConf,
          syncSeq: 5,
          version: 2,
          updatedAt: WEB_TEST_ISO,
          contentSha256: sha256Hex("Server v2"),
          data: {
            id: docConf,
            workspaceId: "ws_1",
            spaceId: "spc_1",
            kind: "article",
            title: "Conflict Cache Doc",
            contentMarkdown: "Server v2",
            tags: [],
            pinned: false,
            archivedAt: null,
            deletedAt: null,
            version: 2,
            createdAt: WEB_TEST_ISO,
            updatedAt: WEB_TEST_ISO,
          },
        },
        {
          key: `document:${docRollback}`,
          entityType: "document",
          entityId: docRollback,
          spaceId: asSpaceId("spc_1"),
          scopeRootType: "document",
          scopeRootId: docRollback,
          syncSeq: 6,
          version: 3,
          updatedAt: WEB_TEST_ISO,
          contentSha256: sha256Hex("Auto merged body"),
          data: {
            id: docRollback,
            workspaceId: "ws_1",
            spaceId: "spc_1",
            kind: "article",
            title: "Rollback Projection Doc",
            contentMarkdown: "Auto merged body",
            tags: [],
            pinned: false,
            archivedAt: null,
            deletedAt: null,
            version: 3,
            createdAt: WEB_TEST_ISO,
            updatedAt: WEB_TEST_ISO,
          },
        },
      ]);

      // Keep another pending mutation in the outbox to prove hasPendingOutbox() never suppresses conflict/rollback invalidations
      await runtime.outboxStore.enqueue({
        mutationId: "mut_unrelated_pending",
        clientId: "cli_rt_test",
        clientSeq: 1,
        partitionKey: "doc:doc_other_pending",
        dependsOn: [],
        op: {
          op: "prose.patch",
          documentId: asDocumentId("doc_other_pending"),
          baseVersion: 1,
          baseContentSha256: sha256Hex("a"),
          contentMarkdown: "b",
          contentSha256: sha256Hex("b"),
          referencedAttachmentIds: [],
        },
        status: "pending",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
        groupId: null,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: null,
      });

      await runtime.outboxStore.enqueue({
        mutationId: "mut_rt_conf_manual",
        clientId: "cli_rt_test",
        clientSeq: 2,
        partitionKey: `doc:${docConf}`,
        dependsOn: [],
        op: {
          op: "prose.patch",
          documentId: docConf,
          baseVersion: 1,
          baseContentSha256: sha256Hex("Base v1"),
          contentMarkdown: "Local v1",
          contentSha256: sha256Hex("Local v1"),
          referencedAttachmentIds: [],
        },
        status: "conflict",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
        conflictDetail: {
          entityId: docConf,
          serverVersion: 2,
          serverContentMarkdown: "Server v2",
          localContentMarkdown: "Local v1",
          baseVersion: 1,
          reason: "overlap",
          detectedAt: WEB_TEST_ISO,
        },
        groupId: null,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
      });

      await runtime.outboxStore.putMergeReview({
        id: "mrev_rt_1",
        documentId: docRollback,
        baseVersion: 2,
        mergedVersion: 3,
        baseContentMarkdown: "Restored pre-merge body",
        mergedContentMarkdown: "Auto merged body",
        orphanedCommentIds: [],
        mergedAt: WEB_TEST_ISO,
        dismissed: false,
      });

      await runtime.engine.start();
      invalidatedKeys.length = 0;

      await runtime.engine.resolveConflictManualMerge("mut_rt_conf_manual", "Merged resolution body");
      expect(invalidatedKeys).toContain(JSON.stringify(inkadeQueryKeys.document(docConf)));
      expect(invalidatedKeys).toContain(JSON.stringify(inkadeQueryKeys.revisions(docConf)));

      // Preserves e2e/conflict-overlay-ux.spec.ts contract: dialog stays open showing empty state
      // after the final conflict resolves (optional C-P2-13 auto-close reverted).
      let openState = true;
      const singleConflict = makeConflictMutation("mut_close_1", docConf);
      const closeContainer = document.createElement("div");
      document.body.appendChild(closeContainer);
      const dialogHandle = await renderWithApp(
        <ConflictResolutionDialog
          conflicts={[singleConflict]}
          onAcceptServer={() => {}}
          onDuplicateAsNew={() => {}}
          onKeepLocal={() => {}}
          onManualMerge={() => {}}
          onOpenChange={(next) => {
            openState = next;
          }}
          open={true}
        />,
        { container: closeContainer },
      );
      await dialogHandle.rerender(
        <ConflictResolutionDialog
          conflicts={[]}
          onAcceptServer={() => {}}
          onDuplicateAsNew={() => {}}
          onKeepLocal={() => {}}
          onManualMerge={() => {}}
          onOpenChange={(next) => {
            openState = next;
          }}
          open={true}
        />,
      );
      await flushUi(3);
      expect(openState).toBe(true);
      await dialogHandle.unmount();
      closeContainer.remove();

      invalidatedKeys.length = 0;
      await runtime.engine.rollbackMergeReview("mrev_rt_1");
      const projectedRollback = await runtime.replicaStore.getEntity<{ contentMarkdown: string }>(
        "document",
        docRollback,
      );
      expect(projectedRollback?.data.contentMarkdown).toBe("Restored pre-merge body");
      expect(invalidatedKeys).toContain(JSON.stringify(inkadeQueryKeys.document(docRollback)));
      expect(invalidatedKeys).toContain(JSON.stringify(inkadeQueryKeys.revisions(docRollback)));
    } finally {
      detachSink();
      await runtime.dispose();
    }
  });

  it("WebSyncProvider keeps action and banner consumers at 0 extra re-renders while snapshot/status consumers update", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);

    let seq = 0;
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/sync/pull")) {
        seq += 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              serverInstanceId: "srv_split_1",
              syncEpoch: "ep_split_1",
              serverCurrentSeq: seq,
              bootstrapStartSeq: null,
              scopeHash: "scope_split_1",
              entries: [],
              hasMore: false,
              nextCursor: null,
              appliedSeq: seq,
              rebootstrapRequired: false,
              rebootstrapReason: null,
              workspaceSchemaVersion: 1,
            }),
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

    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      workspaceId: "ws_default",
      principalKind: "user",
      tokenId: null,
      tokenName: "",
      userId: "usr_split_1",
      scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
      visibleSpaces: [],
      effectiveSummary: {
        permission: "write",
        allowedSpaceIds: "*",
        includeDescendants: true,
        tagAllowlist: null,
        allowedEntityTypes: null,
        denyHardDelete: false,
      },
    });

    const counts = { actions: 0, onlineSelector: 0, snapshot: 0 };
    let capturedActions: ReturnType<typeof useWebSyncActions> = null;
    let observedOnline = true;
    let observedLastSeq = 0;
    const selectOnline = (state: SyncEngineState | null): boolean => state?.online ?? true;

    function ActionAndBannerConsumer(): null {
      counts.actions += 1;
      capturedActions = useWebSyncActions();
      useWorkspaceSyncBannerActions();
      return null;
    }

    function OnlineSelectorConsumer(): null {
      counts.onlineSelector += 1;
      observedOnline = useSyncEngineSelector(selectOnline);
      return null;
    }

    function SnapshotStatusConsumer(): React.ReactElement | null {
      counts.snapshot += 1;
      const snap = useWebSyncSnapshot();
      if (snap) {
        observedLastSeq = snap.snapshot.syncState.lastSeq;
      }
      return <ConnectedSyncStatusPill />;
    }

    mounted = await renderWithApp(
      <WebSyncProvider client={client} queryClient={queryClient}>
        <ActionAndBannerConsumer />
        <OnlineSelectorConsumer />
        <SnapshotStatusConsumer />
      </WebSyncProvider>,
      { container, client, queryClient },
    );

    await waitForCondition(
      () =>
        capturedActions !== null &&
        observedLastSeq >= 1 &&
        Boolean(container.querySelector('[data-testid="sync-status-pill"]')),
      { label: "WebSyncProvider initial sync settled" },
    );
    await flushUi(4);

    const baseActions = counts.actions;
    const baseOnline = counts.onlineSelector;
    const baseSnapshot = counts.snapshot;
    const initialSeq = observedLastSeq;

    await act(async () => {
      await capturedActions!.triggerSyncNow();
    });
    await waitForCondition(() => observedLastSeq > initialSeq, {
      label: "snapshot updated on subsequent sync cycle",
    });
    await flushUi(4);

    expect(counts.actions - baseActions).toBe(0);
    expect(counts.onlineSelector - baseOnline).toBe(0);
    expect(counts.snapshot).toBeGreaterThan(baseSnapshot);

    act(() => {
      capturedActions!.runtime.engine.setOnline(false);
    });
    await waitForCondition(() => observedOnline === false, { label: "online switched false" });
    expect(counts.onlineSelector).toBe(baseOnline + 1);
    expect(counts.actions - baseActions).toBe(0);
  });

  it("F4: distinguishes protocol_version_mismatch from workspace_schema_regression in ProtocolMismatchBanner and banner-content-resolver", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);

    mounted = await renderWithApp(
      <ProtocolMismatchBanner blocked blockedReason="protocol_version_mismatch" />,
      { container },
    );
    await flushUi(2);
    expect(container.textContent).toContain(enUS.sync.protocolReasonVersionMismatch);
    expect(container.textContent).not.toContain(enUS.sync.protocolMismatchWorkspaceSchemaDesc);

    await mounted.rerender(
      <ProtocolMismatchBanner blocked blockedReason="workspace_schema_regression" />,
    );
    await flushUi(2);
    expect(container.textContent).toContain(enUS.sync.protocolMismatchWorkspaceSchemaDesc);
    expect(container.textContent).not.toContain(enUS.sync.protocolReasonUnknown);

    const t = ((key: string) => {
      if (key === "sync.protocolMismatchTitle") return enUS.sync.protocolMismatchTitle;
      if (key === "sync.protocolReasonVersionMismatch") return enUS.sync.protocolReasonVersionMismatch;
      if (key === "sync.protocolMismatchWorkspaceSchemaDesc") {
        return enUS.sync.protocolMismatchWorkspaceSchemaDesc;
      }
      if (key === "sync.protocolReasonUnknown") return enUS.sync.protocolReasonUnknown;
      return key;
    }) as Parameters<typeof resolveBannerContent>[1]["t"];

    const bannerParams: Parameters<typeof resolveBannerContent>[1] = {
      t,
      busy: false,
      onReloginClick: () => undefined,
      onDismissPwa: () => undefined,
      onDismissSafariItp: () => undefined,
      onIgnoreDomainMigration: () => undefined,
      onDismissQuota: () => undefined,
    };
    const protocolBanner = resolveBannerContent(
      {
        kind: "protocol_mismatch",
        tone: "danger",
        reason: "protocol_version_mismatch",
        totalCount: 1,
      },
      bannerParams,
    );
    expect(protocolBanner.message).toContain(enUS.sync.protocolReasonVersionMismatch);
    expect(protocolBanner.message).not.toContain(enUS.sync.protocolMismatchWorkspaceSchemaDesc);

    const schemaBanner = resolveBannerContent(
      {
        kind: "protocol_mismatch",
        tone: "danger",
        reason: "workspace_schema_regression",
        totalCount: 1,
      },
      bannerParams,
    );
    expect(schemaBanner.message).toContain(enUS.sync.protocolMismatchWorkspaceSchemaDesc);
    expect(schemaBanner.message).not.toContain(enUS.sync.protocolReasonUnknown);
  });

  it("SyncStatusPill surfaces offline/unreachable connectivity and triggers onRetryConnection from popover", async () => {
    sessionConnectivityStore.resetForTests();
    const container = document.createElement("div");
    document.body.appendChild(container);
    let retried = 0;
    try {
      act(() => {
        sessionConnectivityStore.setAuthOfflineFallback(true);
      });
      mounted = await renderWithApp(
        <SyncStatusPill
          onRetryConnection={() => {
            retried += 1;
          }}
          state={makeSyncState({ phase: "idle", online: true, pendingCount: 0 })}
        />,
        { container },
      );
      await flushUi(3);

      const trigger = container.querySelector<HTMLButtonElement>('[data-testid="sync-status-pill"]');
      expect(trigger?.getAttribute("data-sync-quiet")).toBe("false");
      expect(trigger?.getAttribute("data-sync-tone")).toBe("warning");
      expect(trigger?.textContent).toContain("Offline");

      await act(async () => {
        trigger?.click();
        await Promise.resolve();
      });
      await flushUi(3);
      const popover = document.body.querySelector<HTMLElement>('[data-testid="sync-status-popover"]');
      expect(popover?.textContent).toContain(enUS.connectivity.offlineLocalBanner);
      const retryBtn = popover?.querySelector<HTMLButtonElement>('[data-testid="sync-pill-retry-connection"]');
      expect(retryBtn).not.toBeNull();
      await act(async () => {
        retryBtn?.click();
        await Promise.resolve();
      });
      expect(retried).toBe(1);
    } finally {
      sessionConnectivityStore.resetForTests();
    }
  });

  it("C-P0-03: suppresses immediate pagehide emergency draft resurrection across manual_merge, accept_server, and keep_local", async () => {
    const actions: readonly SyncConflictResolvedEventDetail["action"][] = [
      "manual_merge",
      "accept_server",
      "keep_local",
    ];
    for (const action of actions) {
      const docId = asDocumentId(`doc_no_resurrect_${action}`);
      const baseDoc = {
        ...makeConflictMutation(`mut_nr_${action}`, docId).conflictDetail,
        id: docId,
        workspaceId: "ws_default",
        spaceId: asSpaceId("spc_research"),
        kind: "article" as const,
        title: "No Resurrect",
        slug: "no-resurrect",
        contentMarkdown: "PLAINBASE",
        contentText: "PLAINBASE",
        excerpt: "PLAINBASE",
        tags: [],
        version: 2,
        pinned: false,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
        trashedAt: null,
        archivedAt: null,
      };
      const client = createTestInkadeClient();
      const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
      writeWebArticleEmergencyDraft(workspaceScope, {
        documentId: docId,
        baseVersion: 1,
        cleanMarkdown: "PLAINBASE",
        contentMarkdown: "PLAINBASE PLAINLOCAL",
        updatedAt: WEB_TEST_ISO,
        sessionId: "prior-session",
      });
      writeConflictedEmergencyDraftMarker(workspaceScope, {
        documentId: docId,
        baseVersion: 1,
        serverDoc: baseDoc as never,
        updatedAt: WEB_TEST_ISO,
      });

      const latestDraftRef = { current: "PLAINBASE PLAINLOCAL" };
      const lastCleanServerBodyRef = { current: "PLAINBASE" as string | null };
      let cancelCalls = 0;
      const editorRef = {
        current: {
          flushMarkdown: () => "PLAINBASE PLAINLOCAL",
          hasPendingChanges: () => true,
        },
      };

      function EditorLifecycleProbe() {
        const [draftMarkdown, setDraftMarkdown] = useState("PLAINBASE PLAINLOCAL");
        const [isDirty, setIsDirty] = useState(true);
        const [, setConflict] = useState<{ serverDoc: typeof baseDoc | null } | null>({
          serverDoc: baseDoc,
        });
        const [, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "unsaved">("unsaved");
        useDocumentEmergencyDraftLifecycle({
          documentId: docId,
          doc: baseDoc as never,
          isReadOnly: false,
          isDirty,
          hasConflict: true,
          conflictServerDoc: baseDoc as never,
          canonicalEditorBody: "PLAINBASE",
          draftMarkdown,
          latestDraftRef,
          lastCleanServerBodyRef,
          editorRef: editorRef as never,
          setDraftMarkdown,
          setIsDirty,
          setConflict: setConflict as never,
          setAutosaveStatus,
          saveMutation: { mutateAsync: () => Promise.reject(new Error("unused")) } as never,
          cancelDebouncedAutosave: () => {
            cancelCalls += 1;
          },
        });
        return null;
      }

      const container = document.createElement("div");
      document.body.appendChild(container);
      const handle = await renderWithApp(<EditorLifecycleProbe />, { container, client });
      try {
        await flushUi(3);
        // Dispatch conflict-resolved and immediately trigger pagehide synchronously (0ms / <10ms).
        act(() => {
          window.dispatchEvent(
            new CustomEvent<SyncConflictResolvedEventDetail>(SYNC_CONFLICT_RESOLVED_EVENT, {
              detail: {
                entityId: docId,
                documentId: docId,
                entityType: "document",
                action,
                resolvedMarkdown: action === "manual_merge" ? "PLAINMERGED" : "PLAINSERVER",
              },
            }),
          );
          window.dispatchEvent(new Event("pagehide"));
        });
        expect(cancelCalls).toBeGreaterThanOrEqual(1);
        expect(readWebArticleEmergencyDraft(workspaceScope, docId)).toBeNull();
        expect(readConflictedEmergencyDraftMarker(workspaceScope, docId)).toBeNull();
      } finally {
        await handle.unmount();
        container.remove();
      }
      // Also confirm unmount flush did not resurrect the old draft.
      expect(readWebArticleEmergencyDraft(workspaceScope, docId)).toBeNull();
      expect(readConflictedEmergencyDraftMarker(workspaceScope, docId)).toBeNull();
    }
  });
});

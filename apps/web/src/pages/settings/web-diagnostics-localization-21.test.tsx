import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { buildReplicaEntityRecord, SyncEngineProvider } from "@inkade/client-runtime";
import { asDocumentId, asSpaceId, type TestEmbeddingResult } from "@inkade/core";
import { initInkadeI18n, t } from "@inkade/i18n";
import {
  MemoryReplicaStore,
  type DeadLetterRecord,
  type SyncEngineState,
} from "@inkade/sync-engine";
import {
  createInkadeNotifier,
  Form,
  FormControl,
  FormField,
  FormItem,
  FormMessage,
  resolveUserFacingError,
  type ToastManagerLike,
} from "@inkade/ui";
import { act, createElement, isValidElement, useEffect } from "react";
import { useForm } from "react-hook-form";
import { ViewErrorBoundary } from "../../components/shell/ViewErrorBoundary.tsx";
import { GlobalStatusBannerHost } from "../../features/shell/GlobalStatusBannerHost.tsx";
import { ViewLoadErrorCard } from "../../features/shell/ViewLoadErrorCard.tsx";
import { ProtocolMismatchBanner } from "../../features/sync/SyncGuardBanners.tsx";
import { SyncStatusPill } from "../../features/sync/SyncStatusPill.tsx";
import { sessionConnectivityStore } from "../../lib/session-connectivity-store.ts";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { AccountSettings } from "./AccountSettings.tsx";
import { EmbeddingConfigSection } from "./EmbeddingConfigSection.tsx";
import { AI_FORM_DEFAULTS, type AiFormValues } from "./intelligence-form.ts";
import { SyncDeadLettersCard } from "./offline-sync/SyncDiagnosticsAndDeadLetters.tsx";
import { SyncEngineStatusCard } from "./offline-sync/SyncEngineStatusCard.tsx";

const SQLITE_CANARY = "CANARY_SQLITE_SECRET";
const TOKEN_CANARY = "tok_canary";
const PATH_CANARY = "/Users/secret/db.sqlite";
const RAW_COMBINED_DIAGNOSTIC = `SQLITE_BUSY: UNIQUE constraint failed ${SQLITE_CANARY} Bearer ${TOKEN_CANARY} ${PATH_CANARY}`;

function makeSyncState(overrides: Partial<SyncEngineState> = {}): SyncEngineState {
  return {
    phase: "idle",
    online: true,
    isLeader: true,
    namespace: "ns_diag_21",
    clientId: "cli_diag_21",
    serverInstanceId: "srv_diag_21",
    syncEpoch: "ep_diag_21",
    lastSeq: 12,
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

function makeFakeToastManager() {
  const added: Array<Parameters<ToastManagerLike["add"]>[0]> = [];
  let seq = 0;
  const manager: ToastManagerLike = {
    add: (opts) => {
      seq += 1;
      added.push(opts);
      return `toast_${seq}`;
    },
    close: () => undefined,
  };
  return { manager, added };
}

function stripDetailsText(root: ParentNode): string {
  const clone = root.cloneNode(true) as Element;
  for (const details of Array.from(clone.querySelectorAll("details"))) {
    details.remove();
  }
  return clone.textContent ?? "";
}

function EmbeddingProbe({ lastEmbTest }: { readonly lastEmbTest: TestEmbeddingResult }) {
  const form = useForm<AiFormValues>({
    defaultValues: AI_FORM_DEFAULTS,
  });
  return (
    <Form {...form}>
      <EmbeddingConfigSection
        aiSettings={undefined}
        canReindex
        embClearKey={false}
        embProvider="local"
        form={form}
        lastEmbTest={lastEmbTest}
        onEmbeddingProviderChange={() => undefined}
        onTestEmbedding={() => undefined}
        testEmbPending={false}
      />
    </Form>
  );
}

function FormMessageProbe({ errorMessage }: { readonly errorMessage: string }) {
  const form = useForm<{ readonly name: string }>({ defaultValues: { name: "" } });
  useEffect(() => {
    form.setError("name", { type: "manual", message: errorMessage });
  }, [errorMessage, form]);
  return (
    <Form {...form}>
      <FormField
        control={form.control}
        name="name"
        render={({ field }) => (
          <FormItem>
            <FormControl>
              <input aria-label="name" {...field} />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </Form>
  );
}

function ThrowingView({ message }: { readonly message: string }): never {
  throw new Error(message);
}

function renderAdversarialMismatchBanner(reason: string): React.ReactElement | null {
  const node: unknown = Reflect.apply(createElement, null, [
    ProtocolMismatchBanner,
    { blocked: true, blockedReason: reason },
  ]);
  return isValidElement(node) ? node : null;
}

async function flushUi(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function assertDetailsCollapsedRedactedWithCopy(container: ParentNode, label: string): void {
  const detailsList = Array.from(container.querySelectorAll<HTMLDetailsElement>("details"));
  expect(detailsList.length).toBeGreaterThan(0);
  let diagnosticDetailsCount = 0;
  for (const details of detailsList) {
    expect(details.open).toBe(false);
    const text = details.textContent ?? "";
    expect(text).not.toContain(SQLITE_CANARY);
    expect(text).not.toContain(TOKEN_CANARY);
    expect(text).not.toContain(PATH_CANARY);
    // Non-diagnostic collapsible maintenance sections (e.g. OfflineSyncSettings advanced drawer)
    // still obey collapsed + zero-canary guards above without carrying redacted error payloads.
    if (details.getAttribute("data-testid") === "sync-advanced-maintenance") {
      continue;
    }
    diagnosticDetailsCount += 1;
    expect(text).toContain("[REDACTED]");
    expect(text).toContain("[PATH]");
    expect(text).toContain("[SQL]");
    expect(details.querySelector('[data-slot="copy-button"]')).not.toBeNull();
  }
  expect(diagnosticDetailsCount).toBeGreaterThan(0);
  const primaryText = stripDetailsText(container);
  expect(primaryText, label).not.toContain(SQLITE_CANARY);
  expect(primaryText, label).not.toContain(TOKEN_CANARY);
  expect(primaryText, label).not.toContain(PATH_CANARY);
}

describe("#21 & R10 web bilingual diagnostics localization", () => {
  let harness: WebDomHarness | null = null;
  let mounted: RenderedAppHandle | null = null;

  afterEach(async () => {
    if (mounted) {
      await mounted.unmount();
      mounted = null;
    }
    sessionConnectivityStore.resetForTests();
    harness?.cleanup();
    harness = null;
    initInkadeI18n("zh-CN");
  });

  it("renders bilingual settings, banners, screen-reader labels, and notifications without leaking raw internal diagnostics", async () => {
    const deadLetters: DeadLetterRecord[] = [
      {
        mutationId: "mut_diag_dl_1",
        clientId: "cli_diag_21",
        clientSeq: 1,
        partitionKey: "doc:doc_diag_1",
        dependsOn: [],
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: asDocumentId("doc_diag_1"),
          patch: { title: "Diag Doc" },
        },
        errorCode: "INTERNAL_ERROR",
        errorMessage: RAW_COMBINED_DIAGNOSTIC,
        failedAt: WEB_TEST_ISO,
        retryable: false,
      },
    ];

    for (const locale of ["zh-CN", "en-US"] as const) {
      harness = installWebDomHarness({ locale });
      initInkadeI18n(locale);
      const failingClient = createTestInkadeClient((input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/api/v1/whoami")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ code: "INTERNAL_ERROR", message: RAW_COMBINED_DIAGNOSTIC }),
              { status: 500, headers: { "content-type": "application/json" } },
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

      act(() => {
        Reflect.apply(sessionConnectivityStore.setProtocolMismatch, sessionConnectivityStore, [
          { blocked: true, reason: SQLITE_CANARY, totalCount: 1 },
        ]);
      });

      mounted = await renderWithApp(
        <div>
          <SyncEngineStatusCard
            bucketMeterCapacity={1024}
            engineState={makeSyncState({ lastError: RAW_COMBINED_DIAGNOSTIC })}
            highlightedSettingId={null}
            onRequestPersist={() => undefined}
            onRequestRebuild={() => undefined}
            onVerify={() => undefined}
            persistPending={false}
            rebuildDisabled={false}
            showVerifyDone={false}
            snapshot={{
              supported: true,
              usage: 100,
              quota: 1024,
              persisted: false,
              storageEngine: "sqlite-opfs",
              sqliteVfsKind: "opfs",
              sqliteJournalMode: "wal",
              replicaEntityCount: 1,
              outboxMutationCount: 0,
            }}
            snapshotPending={false}
            syncBucketSegments={[]}
            syncProps={{
              state: makeSyncState({ lastError: RAW_COMBINED_DIAGNOSTIC }),
              deadLetters,
              diagnostics: [],
              onSyncNow: () => undefined,
              onRetryDeadLetter: () => undefined,
            }}
            usagePercent={10}
            verifyPending={false}
          />
          <div data-section="dead">
            <SyncDeadLettersCard
              deadLetters={deadLetters}
              syncProps={{
                state: makeSyncState({ deadLetterCount: 1 }),
                deadLetters,
                diagnostics: [],
                onRetryDeadLetter: () => undefined,
              }}
            />
          </div>
          <div data-section="account">
            <AccountSettings />
          </div>
          <div data-section="embedding">
            <EmbeddingProbe
              lastEmbTest={{
                ok: false,
                provider: "local",
                model: "local",
                modelKey: "local",
                dimensions: 0,
                latencyMs: 0,
                message: RAW_COMBINED_DIAGNOSTIC,
              }}
            />
          </div>
          <div data-section="banner">
            <GlobalStatusBannerHost />
          </div>
          <div data-section="mismatch">
            {renderAdversarialMismatchBanner(RAW_COMBINED_DIAGNOSTIC)}
          </div>
          <div data-section="pill">
            <SyncStatusPill
              state={makeSyncState({
                protocolMismatchBlocked: true,
                blockedReason: "legacy_outbox_mutations",
              })}
            />
          </div>
          <div data-section="form">
            <FormMessageProbe errorMessage={RAW_COMBINED_DIAGNOSTIC} />
          </div>
        </div>,
        { container: harness.container, client: failingClient },
      );

      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="account-settings-error"]'),
        { label: `account failure card rendered (${locale})` },
      );
      await flushUi(4);

      assertDetailsCollapsedRedactedWithCopy(harness.container, `settings & banners (${locale})`);

      const deadSection = harness.container.querySelector('[data-section="dead"]')!;
      const bannerSection = harness.container.querySelector('[data-section="banner"]')!;
      const mismatchSection = harness.container.querySelector('[data-section="mismatch"]')!;
      const pillSection = harness.container.querySelector('[data-section="pill"]')!;
      const formSection = harness.container.querySelector('[data-section="form"]')!;

      const bannerPrimary = stripDetailsText(bannerSection);
      expect(bannerPrimary).not.toContain(SQLITE_CANARY);
      expect(bannerPrimary).toContain(String(t("sync.protocolReasonUnknown")));

      const mismatchPrimary = stripDetailsText(mismatchSection);
      expect(mismatchPrimary).not.toContain(SQLITE_CANARY);
      expect(mismatchPrimary).toContain(String(t("sync.protocolReasonUnknown")));

      const pillBtn = pillSection.querySelector<HTMLButtonElement>('[data-testid="sync-status-pill"]');
      expect(pillBtn).not.toBeNull();
      const pillAria = pillBtn!.getAttribute("aria-label") ?? "";
      expect(pillAria).not.toContain("legacy_outbox_mutations");
      expect(pillAria).not.toContain(SQLITE_CANARY);
      expect(pillAria).toBe(String(t("sync.pillBlockedAria")));

      const formAlert = formSection.querySelector('[role="alert"]');
      expect(formAlert?.textContent).toBe(String(t("errors.validationError")));

      if (locale === "zh-CN") {
        expect(bannerPrimary).toMatch(/[\u4e00-\u9fff]/);
        expect(mismatchPrimary).toMatch(/[\u4e00-\u9fff]/);
        expect(pillAria).toMatch(/[\u4e00-\u9fff]/);
        expect(stripDetailsText(deadSection)).toMatch(/[\u4e00-\u9fff]/);
      }

      const { manager, added } = makeFakeToastManager();
      const notifier = createInkadeNotifier(manager);
      notifier.error("Title", SQLITE_CANARY);
      notifier.error("DB", new Error(`SQLITE_BUSY ${SQLITE_CANARY} Bearer ${TOKEN_CANARY}`));
      expect(added[0]?.description).toBe(String(t("errors.unknown")));
      expect(added[0]?.description).not.toContain(SQLITE_CANARY);
      expect(added[1]?.description).not.toContain(SQLITE_CANARY);
      expect(added[1]?.description).not.toContain(TOKEN_CANARY);
      expect(added[1]?.description).not.toContain("SQLITE_BUSY");

      await mounted.unmount();
      mounted = null;
      sessionConnectivityStore.resetForTests();
      harness.cleanup();
      harness = null;
    }
  });

  it("R10 separates unknown write outcome, redacts ViewErrorBoundary and ViewLoadErrorCard details, and blocks blind retry", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    initInkadeI18n("en-US");

    const timeoutErr = Object.assign(new Error("request timed out"), { name: "TimeoutError" });
    const http504 = { status: 504, message: "Gateway Timeout" };
    const internalErr = { code: "INTERNAL_ERROR", message: RAW_COMBINED_DIAGNOSTIC };
    for (const err of [timeoutErr, http504, internalErr]) {
      const readResolved = resolveUserFacingError(err);
      expect(readResolved.isUnknownWriteOutcome).toBe(false);
      expect(readResolved.allowBlindRetry).toBe(true);
      expect(readResolved.description).not.toBe(String(t("errors.unknownWriteOutcome")));
      expect(readResolved.description).not.toContain(SQLITE_CANARY);

      const resolved = resolveUserFacingError(err, { isWriteOperation: true });
      expect(resolved.isUnknownWriteOutcome).toBe(true);
      expect(resolved.allowBlindRetry).toBe(false);
      expect(resolved.description).toBe(String(t("errors.unknownWriteOutcome")));
      expect(resolved.userMessage).toBe(String(t("errors.unknownWriteOutcome")));
      expect(resolved.description).not.toContain(SQLITE_CANARY);
    }

    const deadLetters: DeadLetterRecord[] = [
      {
        mutationId: "mut_r10_timeout",
        clientId: "cli_r10",
        clientSeq: 1,
        partitionKey: "doc:doc_r10",
        dependsOn: [],
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: asDocumentId("doc_r10"),
          patch: { title: "R10 Doc" },
        },
        errorCode: "INTERNAL_ERROR",
        errorMessage: "504 Gateway Timeout",
        failedAt: WEB_TEST_ISO,
        retryable: true,
      },
    ];

    mounted = await renderWithApp(
      <div>
        <SyncDeadLettersCard
          deadLetters={deadLetters}
          syncProps={{
            state: makeSyncState({ deadLetterCount: 1, lastError: "504 Gateway Timeout" }),
            deadLetters,
            diagnostics: [],
            onRetryDeadLetter: () => undefined,
          }}
        />
        <SyncStatusPill
          onSyncNow={() => undefined}
          state={makeSyncState({ lastError: "504 Gateway Timeout" })}
        />
        <div data-section="sync-card-normal">
          <SyncEngineStatusCard
            bucketMeterCapacity={1024}
            engineState={makeSyncState({ lastError: "504 Gateway Timeout" })}
            highlightedSettingId={null}
            onRequestPersist={() => undefined}
            onRequestRebuild={() => undefined}
            onVerify={() => undefined}
            persistPending={false}
            rebuildDisabled={false}
            showVerifyDone={false}
            snapshot={{ supported: true, usage: 100, quota: 1024, persisted: true, storageEngine: "sqlite-opfs", sqliteVfsKind: "opfs", sqliteJournalMode: "wal", replicaEntityCount: 1, outboxMutationCount: 0 }}
            snapshotPending={false}
            syncBucketSegments={[]}
            syncProps={{ state: makeSyncState({ lastError: "504 Gateway Timeout" }), deadLetters: [], diagnostics: [], onSyncNow: () => undefined }}
            usagePercent={10}
            verifyPending={false}
          />
        </div>
        <div data-section="sync-card-degraded">
          <SyncEngineStatusCard
            bucketMeterCapacity={1024}
            engineState={makeSyncState({ lastError: "504 Gateway Timeout" })}
            highlightedSettingId={null}
            onRequestPersist={() => undefined}
            onRequestRebuild={() => undefined}
            onVerify={() => undefined}
            persistPending={false}
            rebuildDisabled={false}
            showVerifyDone={false}
            snapshot={{ supported: true, usage: 100, quota: 1024, persisted: true, storageEngine: "sqlite-opfs", sqliteVfsKind: "opfs", sqliteJournalMode: "wal", replicaEntityCount: 1, outboxMutationCount: 0 }}
            snapshotPending={false}
            syncBucketSegments={[]}
            syncProps={{ state: makeSyncState({ lastError: "504 Gateway Timeout" }), deadLetters: [], diagnostics: [], degraded: { degraded: true, kind: "opfs_locked", errorName: "TimeoutError", errorMessage: "504 Gateway Timeout", directOnlineFallback: true }, onRetryStart: () => undefined }}
            usagePercent={10}
            verifyPending={false}
          />
        </div>
        <ViewErrorBoundary resetKey="r10">
          <ThrowingView message={RAW_COMBINED_DIAGNOSTIC} />
        </ViewErrorBoundary>
        <ViewLoadErrorCard
          description={String(t("common.errorDesc"))}
          detail={RAW_COMBINED_DIAGNOSTIC}
          testId="r10-load-error-card"
          title={String(t("common.errorTitle"))}
        />
        <FormMessageProbe errorMessage={RAW_COMBINED_DIAGNOSTIC} />
      </div>,
      { container: harness.container },
    );
    await flushUi(4);

    const deadLetterCard = harness.container.querySelector<HTMLButtonElement>(
      '[data-testid="dead-letter-retry-btn-mut_r10_timeout"]',
    )?.closest("div")?.parentElement?.parentElement;
    expect(deadLetterCard?.textContent).toContain(String(t("errors.unknownWriteOutcome")));
    const retryDeadLetterBtn = harness.container.querySelector<HTMLButtonElement>(
      '[data-testid="dead-letter-retry-btn-mut_r10_timeout"]',
    );
    expect(retryDeadLetterBtn).not.toBeNull();
    expect(retryDeadLetterBtn?.disabled).toBe(true);
    expect(retryDeadLetterBtn?.getAttribute("data-allow-blind-retry")).toBe("false");

    await mounted.unmount();
    const trashConflictDeadLetters: DeadLetterRecord[] = [
      {
        mutationId: "mut_trash_conflict_1",
        clientId: "cli_trash",
        clientSeq: 2,
        partitionKey: "doc:doc_trash_1",
        dependsOn: [],
        op: {
          op: "prose.patch",
          documentId: asDocumentId("doc_trash_1"),
          baseVersion: 1,
          baseContentSha256: "a".repeat(64),
          contentMarkdown: "local draft",
          contentSha256: "b".repeat(64),
          referencedAttachmentIds: [],
        },
        errorCode: "CONFLICT",
        errorMessage: "Document is in trash and must be restored before updating",
        failedAt: WEB_TEST_ISO,
        retryable: false,
      },
    ];
    const restoredReplica = new MemoryReplicaStore("ns_diag_21_trash");
    await restoredReplica.applyEntriesMonotonic([
      {
        ...buildReplicaEntityRecord(
          "document",
          asDocumentId("doc_trash_1"),
          { id: asDocumentId("doc_trash_1"), trashedAt: null },
          {
            spaceId: asSpaceId("spc_research"),
            scopeRootType: "document",
            scopeRootId: asDocumentId("doc_trash_1"),
            version: 1,
            updatedAt: WEB_TEST_ISO,
          },
        ),
        syncSeq: 1,
      },
    ]);
    const retriedIds: string[] = [];
    mounted = await renderWithApp(
      <SyncEngineProvider engine={null} outboxStore={null} replicaStore={restoredReplica}>
        <SyncDeadLettersCard
          deadLetters={trashConflictDeadLetters}
          syncProps={{
            state: makeSyncState({ deadLetterCount: 1 }),
            deadLetters: trashConflictDeadLetters,
            diagnostics: [],
            onRetryDeadLetter: (id) => {
              retriedIds.push(id);
            },
          }}
        />
      </SyncEngineProvider>,
      { container: harness.container },
    );
    await waitForCondition(
      () => {
        const btn = harness!.container.querySelector<HTMLButtonElement>(
          '[data-testid="dead-letter-retry-btn-mut_trash_conflict_1"]',
        );
        return btn && !btn.disabled ? btn : null;
      },
      { label: "trash conflict retry unlocks once replica shows trashedAt === null" },
    );
    const trashRetryBtn = harness.container.querySelector<HTMLButtonElement>(
      '[data-testid="dead-letter-retry-btn-mut_trash_conflict_1"]',
    );
    expect(trashRetryBtn).not.toBeNull();
    expect(trashRetryBtn?.disabled).toBe(false);
    expect(trashRetryBtn?.getAttribute("data-allow-blind-retry")).toBe("true");
    await act(async () => {
      trashRetryBtn?.click();
      await Promise.resolve();
    });
    expect(retriedIds).toEqual(["mut_trash_conflict_1"]);
    await mounted.unmount();

    // Negative check 1: replicaStore present but entity is missing (null) -> retry stays disabled
    const emptyReplica = new MemoryReplicaStore("ns_diag_21_trash_missing");
    mounted = await renderWithApp(
      <SyncEngineProvider engine={null} outboxStore={null} replicaStore={emptyReplica}>
        <SyncDeadLettersCard
          deadLetters={trashConflictDeadLetters}
          syncProps={{
            state: makeSyncState({ deadLetterCount: 1 }),
            deadLetters: trashConflictDeadLetters,
            diagnostics: [],
            onRetryDeadLetter: () => undefined,
          }}
        />
      </SyncEngineProvider>,
      { container: harness.container },
    );
    await flushUi(3);
    const missingBtn = harness.container.querySelector<HTMLButtonElement>(
      '[data-testid="dead-letter-retry-btn-mut_trash_conflict_1"]',
    );
    expect(missingBtn?.disabled).toBe(true);
    expect(missingBtn?.getAttribute("data-allow-blind-retry")).toBe("false");
    await mounted.unmount();

    // Negative check 2: replicaStore present but entity still has trashedAt !== null -> retry stays disabled
    const stillTrashedReplica = new MemoryReplicaStore("ns_diag_21_trash_active");
    await stillTrashedReplica.applyEntriesMonotonic([
      {
        ...buildReplicaEntityRecord(
          "document",
          asDocumentId("doc_trash_1"),
          { id: asDocumentId("doc_trash_1"), trashedAt: WEB_TEST_ISO },
          {
            spaceId: asSpaceId("spc_research"),
            scopeRootType: "document",
            scopeRootId: asDocumentId("doc_trash_1"),
            version: 1,
            updatedAt: WEB_TEST_ISO,
          },
        ),
        syncSeq: 1,
      },
    ]);
    mounted = await renderWithApp(
      <SyncEngineProvider engine={null} outboxStore={null} replicaStore={stillTrashedReplica}>
        <SyncDeadLettersCard
          deadLetters={trashConflictDeadLetters}
          syncProps={{
            state: makeSyncState({ deadLetterCount: 1 }),
            deadLetters: trashConflictDeadLetters,
            diagnostics: [],
            onRetryDeadLetter: () => undefined,
          }}
        />
      </SyncEngineProvider>,
      { container: harness.container },
    );
    await flushUi(3);
    const stillTrashedBtn = harness.container.querySelector<HTMLButtonElement>(
      '[data-testid="dead-letter-retry-btn-mut_trash_conflict_1"]',
    );
    expect(stillTrashedBtn?.disabled).toBe(true);
    expect(stillTrashedBtn?.getAttribute("data-allow-blind-retry")).toBe("false");
    await mounted.unmount();

    mounted = await renderWithApp(
      <div>
        <SyncStatusPill
          onSyncNow={() => undefined}
          state={makeSyncState({ lastError: "504 Gateway Timeout" })}
        />
        <div data-section="sync-card-normal">
          <SyncEngineStatusCard
            bucketMeterCapacity={1024}
            engineState={makeSyncState({ lastError: "504 Gateway Timeout" })}
            highlightedSettingId={null}
            onRequestPersist={() => undefined}
            onRequestRebuild={() => undefined}
            onVerify={() => undefined}
            persistPending={false}
            rebuildDisabled={false}
            showVerifyDone={false}
            snapshot={{ supported: true, usage: 100, quota: 1024, persisted: true, storageEngine: "sqlite-opfs", sqliteVfsKind: "opfs", sqliteJournalMode: "wal", replicaEntityCount: 1, outboxMutationCount: 0 }}
            snapshotPending={false}
            syncBucketSegments={[]}
            syncProps={{ state: makeSyncState({ lastError: "504 Gateway Timeout" }), deadLetters: [], diagnostics: [], onSyncNow: () => undefined }}
            usagePercent={10}
            verifyPending={false}
          />
        </div>
        <div data-section="sync-card-degraded">
          <SyncEngineStatusCard
            bucketMeterCapacity={1024}
            engineState={makeSyncState({ lastError: "504 Gateway Timeout" })}
            highlightedSettingId={null}
            onRequestPersist={() => undefined}
            onRequestRebuild={() => undefined}
            onVerify={() => undefined}
            persistPending={false}
            rebuildDisabled={false}
            showVerifyDone={false}
            snapshot={{ supported: true, usage: 100, quota: 1024, persisted: true, storageEngine: "sqlite-opfs", sqliteVfsKind: "opfs", sqliteJournalMode: "wal", replicaEntityCount: 1, outboxMutationCount: 0 }}
            snapshotPending={false}
            syncBucketSegments={[]}
            syncProps={{ state: makeSyncState({ lastError: "504 Gateway Timeout" }), deadLetters: [], diagnostics: [], degraded: { degraded: true, kind: "opfs_locked", errorName: "TimeoutError", errorMessage: "504 Gateway Timeout", directOnlineFallback: true }, onRetryStart: () => undefined }}
            usagePercent={10}
            verifyPending={false}
          />
        </div>
        <ViewErrorBoundary resetKey="r10">
          <ThrowingView message={RAW_COMBINED_DIAGNOSTIC} />
        </ViewErrorBoundary>
        <ViewLoadErrorCard
          description={String(t("common.errorDesc"))}
          detail={RAW_COMBINED_DIAGNOSTIC}
          testId="r10-load-error-card"
          title={String(t("common.errorTitle"))}
        />
        <FormMessageProbe errorMessage={RAW_COMBINED_DIAGNOSTIC} />
      </div>,
      { container: harness.container },
    );
    await flushUi(4);

    const pillBtn = harness.container.querySelector<HTMLButtonElement>('[data-testid="sync-status-pill"]');
    await act(async () => {
      pillBtn?.click();
      await Promise.resolve();
    });
    await flushUi(3);
    const popover = document.body.querySelector<HTMLElement>('[data-testid="sync-status-popover"]');
    expect(popover).not.toBeNull();
    const syncNowBtn = Array.from(popover!.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("Sync now"),
    );
    expect(syncNowBtn?.disabled).toBe(false);
    expect(stripDetailsText(popover!)).toContain(String(t("errors.timeout")));
    expect(stripDetailsText(popover!)).not.toContain("504 Gateway Timeout");
    expect(stripDetailsText(popover!)).not.toContain(String(t("errors.unknownWriteOutcome")));
    expect(popover!.querySelector<HTMLDetailsElement>("details[data-testid='sync-pill-diagnostics']")?.open).toBe(false);

    const normalCardSyncBtn = Array.from(
      harness.container.querySelectorAll<HTMLButtonElement>('[data-section="sync-card-normal"] button'),
    ).find((b) => b.textContent?.includes("Sync now"));
    expect(normalCardSyncBtn?.disabled).toBe(false);
    const degradedCardRetryBtn = Array.from(
      harness.container.querySelectorAll<HTMLButtonElement>('[data-section="sync-card-degraded"] button'),
    ).find((b) => b.textContent?.includes(String(t("sync.actionRetryLocalStorage"))));
    expect(degradedCardRetryBtn?.disabled).toBe(false);

    const boundaryCard = harness.container.querySelector<HTMLElement>('[data-testid="view-error-boundary-fallback"]');
    expect(boundaryCard).not.toBeNull();
    expect(stripDetailsText(boundaryCard!)).toContain(String(t("common.errorDesc")));
    expect(stripDetailsText(boundaryCard!)).not.toContain(String(t("errors.unknownWriteOutcome")));
    assertDetailsCollapsedRedactedWithCopy(boundaryCard!, "ViewErrorBoundary");

    const loadErrorCard = harness.container.querySelector<HTMLElement>('[data-testid="r10-load-error-card"]');
    expect(loadErrorCard).not.toBeNull();
    assertDetailsCollapsedRedactedWithCopy(loadErrorCard!, "ViewLoadErrorCard");

    const formMsg = harness.container.querySelector('[data-slot="form-message"]');
    expect(formMsg?.textContent).toBe(String(t("errors.validationError")));
  });
});

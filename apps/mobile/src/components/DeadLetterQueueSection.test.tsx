import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { asDocumentId } from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import type { BlockedMutationDetail, DeadLetterRecord } from "@inkade/sync-engine";
import { act } from "react";
import {
  createRoot,
  flushMicrotasks,
  installMobileJsdomSession,
} from "../test-utils/rn-dom-queries.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";

let DeadLetterQueueSection: typeof import("./DeadLetterQueueSection.tsx").DeadLetterQueueSection;
let DeadLetterDiscardPreviewSheet: typeof import("./DeadLetterQueueSection.tsx").DeadLetterDiscardPreviewSheet;
let BlockedMutationsSection: typeof import("./BlockedMutationsSection.tsx").BlockedMutationsSection;
let InkadeMobileThemeProvider: typeof import("../theme/ThemeProvider.tsx").InkadeMobileThemeProvider;

const OVERSIZED_DL: DeadLetterRecord = {
  mutationId: "dl_mob_over",
  clientId: "cli_mob",
  clientSeq: 1,
  partitionKey: "doc:doc_mob_over",
  dependsOn: [],
  op: {
    op: "prose.patch",
    documentId: asDocumentId("doc_mob_over"),
    baseVersion: 1,
    baseContentSha256: "0".repeat(64),
    contentMarkdown: "x".repeat(128),
    referencedAttachmentIds: [],
  },
  errorCode: "PAYLOAD_TOO_LARGE",
  errorMessage: "Exceeds limit",
  failedAt: "2026-12-20T00:00:00.000Z",
  retryable: false,
};

const BLOCKED_DIRECT: BlockedMutationDetail = {
  mutation: {
    mutationId: "blk_mob_direct",
    clientId: "cli_mob",
    clientSeq: 2,
    partitionKey: "doc:doc_mob_1",
    dependsOn: [],
    op: {
      op: "object.patch",
      entityType: "document",
      entityId: asDocumentId("doc_mob_1"),
      patch: { title: "Blocked Direct" },
    },
    status: "blocked_by_dependency",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
  },
  deadLetterBlockerIds: [],
  conflictBlockerIds: [],
  canRetryDirectly: true,
  allowedActions: ["retry", "discard"],
};

const BLOCKED_BY_DL: BlockedMutationDetail = {
  mutation: {
    ...BLOCKED_DIRECT.mutation,
    mutationId: "blk_mob_dep",
    clientSeq: 3,
    dependsOn: ["dl_mob_over"],
  },
  deadLetterBlockerIds: ["dl_mob_over"],
  conflictBlockerIds: [],
  canRetryDirectly: false,
  allowedActions: ["discard"],
};

describe("Mobile R1 DeadLetterQueueSection & BlockedMutationsSection", () => {
  beforeAll(async () => {
    await ensureRnModuleMocks();
    initInkadeI18n("en-US");
    DeadLetterQueueSection = (await import("./DeadLetterQueueSection.tsx")).DeadLetterQueueSection;
    DeadLetterDiscardPreviewSheet = (await import("./DeadLetterQueueSection.tsx")).DeadLetterDiscardPreviewSheet;
    BlockedMutationsSection = (await import("./BlockedMutationsSection.tsx")).BlockedMutationsSection;
    InkadeMobileThemeProvider = (await import("../theme/ThemeProvider.tsx")).InkadeMobileThemeProvider;
  });

  afterEach(() => {
    // dom session cleaned per test
  });

  test("disables verbatim retry for PAYLOAD_TOO_LARGE, supports JSON export preview, and renders blocked recovery actions", async () => {
    const cleanupDom = installMobileJsdomSession();
    const container = document.createElement("div");
    const root = createRoot(container);
    const exportedIds: string[] = [];
    const retriedIds: string[] = [];
    const retriedBlockedIds: string[] = [];
    const discardedBlockedIds: string[] = [];

    try {
      await act(async () => {
        root.render(
          <InkadeI18nProvider>
            <InkadeMobileThemeProvider>
              <DeadLetterQueueSection
                busyIds={new Set()}
                exportedPayload={{
                  mutationId: "dl_mob_over",
                  json: '{\n  "schemaVersion": 1,\n  "mutationId": "dl_mob_over"\n}',
                }}
                items={[OVERSIZED_DL]}
                onCopyMarkdown={() => undefined}
                onDiscard={() => undefined}
                onExportJson={(id) => exportedIds.push(id)}
                onRetry={(id) => retriedIds.push(id)}
              />
              <BlockedMutationsSection
                busyIds={new Set()}
                items={[BLOCKED_DIRECT, BLOCKED_BY_DL]}
                onDiscard={(id) => discardedBlockedIds.push(id)}
                onRetry={(id) => retriedBlockedIds.push(id)}
              />
            </InkadeMobileThemeProvider>
          </InkadeI18nProvider>,
        );
        await flushMicrotasks();
      });

      const getByTestId = (id: string): HTMLElement => {
        const found = container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        if (!found) throw new Error(`Missing testID=${id}`);
        return found;
      };
      const press = async (el: Element): Promise<void> => {
        await act(async () => {
          el.dispatchEvent(new Event("click", { bubbles: true, cancelable: true }));
          await flushMicrotasks();
        });
      };

      const retryBtn = getByTestId("mobile-dead-letter-retry-dl_mob_over");
      expect(retryBtn.getAttribute("aria-disabled")).toBe("true");
      expect(getByTestId("mobile-dead-letter-oversized-dl_mob_over")).toBeTruthy();

      await press(getByTestId("mobile-dead-letter-export-dl_mob_over"));
      expect(exportedIds).toEqual(["dl_mob_over"]);
      expect(getByTestId("mobile-dead-letter-export-preview").textContent).toContain("dl_mob_over");

      expect(container.querySelector('[data-testid="mobile-blocked-retry-blk_mob_direct"]')).toBeTruthy();
      expect(container.querySelector('[data-testid="mobile-blocked-retry-blk_mob_dep"]')).toBeNull();
      expect(getByTestId("mobile-blocked-sources-blk_mob_dep").textContent).toContain("dl_mob_over");

      await press(getByTestId("mobile-blocked-retry-blk_mob_direct"));
      expect(retriedBlockedIds).toEqual(["blk_mob_direct"]);
      await press(getByTestId("mobile-blocked-discard-blk_mob_dep"));
      expect(discardedBlockedIds).toEqual(["blk_mob_dep"]);
      expect(container.querySelectorAll('[data-testid="mobile-blocked-row"]').length).toBe(2);
      expect(retriedIds).toEqual([]);
    } finally {
      await act(async () => {
        root.unmount();
        await flushMicrotasks();
      });
      cleanupDom.restore();
    }
  });

  test("DeadLetterDiscardPreviewSheet shows drop/keep_detached control only when hasDependents && !isAtomicGroup", async () => {
    const cleanupDom = installMobileJsdomSession();
    const container = document.createElement("div");
    const root = createRoot(container);

    const renderSheet = async (opts: { readonly hasDependents: boolean; readonly isAtomicGroup: boolean }) => {
      await act(async () => {
        root.render(
          <InkadeI18nProvider>
            <InkadeMobileThemeProvider>
              <DeadLetterDiscardPreviewSheet
                onClose={() => undefined}
                onConfirm={() => undefined}
                onSelectAction={() => undefined}
                previewState={{
                  kind: "blocked_mutation",
                  mutationId: "blk_sheet_1",
                  preview: {
                    kind: "blocked_mutation",
                    targetMutationId: "blk_sheet_1",
                    groupId: opts.isAtomicGroup ? "grp_1" : null,
                    isAtomicGroup: opts.isAtomicGroup,
                    hasDependents: opts.hasDependents,
                    affectedMutationIds: opts.hasDependents ? ["blk_sheet_1", "blk_sheet_2"] : ["blk_sheet_1"],
                    totalCount: opts.hasDependents ? 2 : 1,
                    sameGroupCount: opts.isAtomicGroup ? 1 : 0,
                    transitiveDependentCount: opts.hasDependents && !opts.isAtomicGroup ? 1 : 0,
                    entitySummaries: [],
                    allowedDependentActions: opts.hasDependents && !opts.isAtomicGroup ? ["drop", "keep_detached"] : ["drop"],
                  },
                  dependentAction: "drop",
                  stale: false,
                  submitting: false,
                  errorMessage: null,
                }}
              />
            </InkadeMobileThemeProvider>
          </InkadeI18nProvider>,
        );
        await flushMicrotasks();
      });
    };

    try {
      await renderSheet({ hasDependents: false, isAtomicGroup: false });
      expect(container.querySelector('[data-testid="mobile-dead-letter-discard-action"]')).toBeNull();

      await renderSheet({ hasDependents: true, isAtomicGroup: true });
      expect(container.querySelector('[data-testid="mobile-dead-letter-discard-action"]')).toBeNull();

      await renderSheet({ hasDependents: true, isAtomicGroup: false });
      expect(container.querySelector('[data-testid="mobile-dead-letter-discard-action"]')).toBeTruthy();
    } finally {
      await act(async () => {
        root.unmount();
        await flushMicrotasks();
      });
      cleanupDom.restore();
    }
  });
});

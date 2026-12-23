import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asApiTokenId,
  asAuditBatchId,
  asAuditLogId,
  asDocumentId,
  asWorkspaceId,
  type AuditBatchDigestSummary,
  type AuditLogRecord,
} from "@inkade/core";
import { act } from "react";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { AuditLogsSettings } from "./AuditLogsSettings.tsx";

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("AuditLogsSettings V2 batchId filtering & batch rollback", () => {
  let harness: WebDomHarness | null = null;
  let mounted: RenderedAppHandle | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
  });

  afterEach(async () => {
    if (mounted) {
      await mounted.unmount();
      mounted = null;
    }
    harness?.cleanup();
    harness = null;
  });

  it("renders mutation batches and invokes rollbackBatch(batchId) when clicked", async () => {
    const batchId = asAuditBatchId("bat_agent_run_1");
    const batches: readonly AuditBatchDigestSummary[] = [
      {
        batchId,
        executionMode: "autonomous",
        tokenId: asApiTokenId("tok_1"),
        tokenName: "Codex Partner",
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
        targets: [{ entityType: "document", entityId: "doc_1" }],
        mutationCount: 2,
        reversible: true,
        reversed: false,
        summary: "Updated project roadmap",
      },
    ];
    const logs: readonly AuditLogRecord[] = [
      {
        id: asAuditLogId("aud_b1"),
        workspaceId: asWorkspaceId("ws_default"),
        principalKind: "token",
        tokenId: asApiTokenId("tok_1"),
        tokenName: "Codex Partner",
        transport: "mcp",
        action: "document.update",
        resource: "document:doc_1",
        spaceId: null,
        documentId: asDocumentId("doc_1"),
        entityType: "document",
        entityId: "doc_1",
        batchId,
        decision: "allowed",
        reason: null,
        summary: "Updated project roadmap",
        reversible: true,
        createdAt: WEB_TEST_ISO,
      },
    ];

    const previewCalls: string[] = [];
    const rolledBackBodies: Array<Record<string, unknown>> = [];
    const rolledBackBatchIds: string[] = [];
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/v1/audit/batches/") && url.endsWith("/rollback-preview") && method === "GET") {
        previewCalls.push(url);
        return Promise.resolve(
          jsonRes({
            batchId,
            actorKinds: ["token"],
            actorNames: ["Codex Partner"],
            callerPermission: "admin",
            callerDenyHardDelete: true,
            totalEntries: 3,
            reversible: [
              {
                auditLogId: asAuditLogId("aud_rev_1"),
                target: { entityType: "document", entityId: "doc_created_1" },
                targetTitle: "Agent Created Draft",
                objectType: "document",
                action: "document.create",
                operationType: "create",
                actorKind: "token",
                actorName: "Codex Partner",
                bucket: "reversible",
                compensation: "move_to_trash",
                reasonCode: null,
                conflictReason: null,
                latestHumanEditAt: null,
                revisionEvidenceComplete: true,
                alreadyReversed: false,
                createdAt: WEB_TEST_ISO,
              },
            ],
            needsComparison: [
              {
                auditLogId: asAuditLogId("aud_cmp_1"),
                target: { entityType: "document", entityId: "doc_edited_1" },
                targetTitle: "Roadmap",
                objectType: "document",
                action: "document.update",
                operationType: "update",
                actorKind: "token",
                actorName: "Codex Partner",
                bucket: "needs_comparison",
                compensation: "restore_revision",
                reasonCode: null,
                conflictReason: "1 subsequent edit(s) detected after this batch",
                latestHumanEditAt: WEB_TEST_ISO,
                revisionEvidenceComplete: true,
                alreadyReversed: false,
                createdAt: WEB_TEST_ISO,
              },
            ],
            irreversible: [
              {
                auditLogId: asAuditLogId("aud_irr_1"),
                target: null,
                targetTitle: null,
                objectType: "document",
                action: "document.update",
                operationType: "update",
                actorKind: "token",
                actorName: "Codex Partner",
                bucket: "irreversible",
                compensation: null,
                reasonCode: "PERMISSION_NARROWED",
                conflictReason: null,
                latestHumanEditAt: null,
                revisionEvidenceComplete: false,
                alreadyReversed: false,
                createdAt: WEB_TEST_ISO,
              },
            ],
            skippedAlreadyReversedCount: 0,
            hasCreatedDocuments: true,
            createdDocumentCompensation: "move_to_trash",
            redactedCount: 1,
            canExecuteBatch: false,
            blockingReasonCode: "PERMISSION_NARROWED",
            generatedAt: WEB_TEST_ISO,
          }),
        );
      }
      if (url.includes("/api/v1/audit/batches/") && url.endsWith("/rollback") && method === "POST") {
        rolledBackBatchIds.push(url);
        const bodyStr = typeof init?.body === "string" ? init.body : "{}";
        rolledBackBodies.push(JSON.parse(bodyStr) as Record<string, unknown>);
        return Promise.resolve(
          jsonRes({
            batchId,
            rolledBackCount: 1,
            skippedAlreadyReversedCount: 0,
            conflicts: [],
            items: [],
          }),
        );
      }
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonRes({
            principalKind: "user",
            userId: "usr_owner",
            workspaceId: "ws_default",
            workspaceRole: "owner",
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false, allowGovernanceMutation: true },
          }),
        );
      }
      if (url.includes("/api/v1/audit-batches")) return Promise.resolve(jsonRes({ batches }));
      if (url.includes("/api/v1/audit-logs")) return Promise.resolve(jsonRes({ auditLogs: logs }));
      if (url.includes("/api/v1/tokens")) return Promise.resolve(jsonRes({ tokens: [] }));
      if (url.includes("/api/v1/documents")) return Promise.resolve(jsonRes({ documents: [], total: 0 }));
      return Promise.resolve(jsonRes({ ok: true }));
    });

    mounted = await renderWithApp(<AuditLogsSettings />, {
      container: harness!.container,
      client,
    });

    const rollbackBtn = await waitForCondition(
      () => harness!.container.querySelector<HTMLButtonElement>(`[data-testid="rollback-batch-${batchId}"]`),
      { label: "batch rollback button" },
    );
    expect(harness!.container.querySelector('[data-testid="audit-batches-strip"]')?.textContent).toContain(
      "Updated project roadmap",
    );

    act(() => {
      rollbackBtn.click();
    });

    // Clicking rollback MUST open the read-only reversibility preview matrix before mutating.
    await waitForCondition(() => previewCalls.length === 1, {
      label: "rollback-preview GET sent",
    });
    expect(rolledBackBatchIds).toHaveLength(0);

    const softDeleteNotice = await waitForCondition(
      () => document.body.querySelector('[data-testid="audit-preview-soft-delete-notice"]'),
      { label: "soft-delete notice in preview dialog" },
    );
    expect(softDeleteNotice.textContent).toContain("Trash");
    expect(document.body.querySelector('[data-testid="audit-preview-redacted-notice"]')?.textContent).toContain("1");
    expect(document.body.querySelector('[data-testid="audit-preview-reversible"]')?.textContent).toContain("Agent Created Draft");
    expect(document.body.querySelector('[data-testid="audit-preview-needs-comparison"]')?.textContent).toContain("Roadmap");
    expect(document.body.querySelector('[data-testid="audit-preview-irreversible"]')?.textContent).toContain(
      "Permission narrowed or out of scope (redacted)",
    );
    expect(document.body.querySelector('[data-testid="audit-preview-irreversible"]')?.textContent).not.toContain(
      "PERMISSION_NARROWED",
    );

    const confirmBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="audit-preview-confirm-rollback"]');
    expect(confirmBtn).not.toBeNull();
    // Mixed batch with blocking PERMISSION_NARROWED item MUST disable atomic batch rollback.
    expect(document.body.querySelector('[data-testid="audit-preview-blocked-banner"]')).not.toBeNull();
    expect(confirmBtn?.disabled).toBe(true);
    expect(rolledBackBatchIds).toHaveLength(0);
  });

  it("gates needs_comparison batches behind explicit unchecked force checkbox and keeps dialog open on conflicts", async () => {
    const batchId = asAuditBatchId("bat_conflict_force_1");
    const batches: readonly AuditBatchDigestSummary[] = [
      {
        batchId,
        executionMode: "autonomous",
        tokenId: asApiTokenId("tok_1"),
        tokenName: "Codex Partner",
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
        targets: [{ entityType: "document", entityId: "doc_1" }],
        mutationCount: 1,
        reversible: true,
        reversed: false,
        summary: "Conflict doc update",
      },
    ];
    const rolledBackBodies: Array<Record<string, unknown>> = [];
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/v1/audit/batches/") && url.endsWith("/rollback-preview") && method === "GET") {
        return Promise.resolve(
          jsonRes({
            batchId,
            actorKinds: ["token"],
            actorNames: ["Codex Partner"],
            callerPermission: "admin",
            callerDenyHardDelete: true,
            totalEntries: 1,
            reversible: [],
            needsComparison: [
              {
                auditLogId: asAuditLogId("aud_cmp_only"),
                target: { entityType: "document", entityId: "doc_1" },
                targetTitle: "Roadmap",
                objectType: "document",
                action: "document.update",
                operationType: "update",
                actorKind: "token",
                actorName: "Codex Partner",
                bucket: "needs_comparison",
                compensation: "restore_revision",
                reasonCode: null,
                conflictReason: "1 subsequent edit(s) detected after this batch",
                latestHumanEditAt: WEB_TEST_ISO,
                revisionEvidenceComplete: true,
                alreadyReversed: false,
                createdAt: WEB_TEST_ISO,
              },
            ],
            irreversible: [],
            skippedAlreadyReversedCount: 0,
            hasCreatedDocuments: false,
            createdDocumentCompensation: null,
            redactedCount: 0,
            canExecuteBatch: true,
            blockingReasonCode: null,
            generatedAt: WEB_TEST_ISO,
          }),
        );
      }
      if (url.includes("/api/v1/audit/batches/") && url.endsWith("/rollback") && method === "POST") {
        rolledBackBodies.push(JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown>);
        return Promise.resolve(
          jsonRes({
            batchId,
            rolledBackCount: 0,
            skippedAlreadyReversedCount: 0,
            conflicts: [
              {
                target: { entityType: "document", entityId: "doc_1" },
                targetTitle: "Roadmap",
                conflictReason: "Still conflicting",
                conflictingAuditIds: [],
                latestHumanEditAt: WEB_TEST_ISO,
              },
            ],
            items: [],
          }),
        );
      }
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonRes({
            principalKind: "user",
            userId: "usr_owner",
            workspaceId: "ws_default",
            workspaceRole: "owner",
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false, allowGovernanceMutation: true },
          }),
        );
      }
      if (url.includes("/api/v1/audit-batches")) return Promise.resolve(jsonRes({ batches }));
      if (url.includes("/api/v1/audit-logs")) return Promise.resolve(jsonRes({ auditLogs: [] }));
      if (url.includes("/api/v1/tokens")) return Promise.resolve(jsonRes({ tokens: [] }));
      if (url.includes("/api/v1/documents")) return Promise.resolve(jsonRes({ documents: [], total: 0 }));
      return Promise.resolve(jsonRes({ ok: true }));
    });

    mounted = await renderWithApp(<AuditLogsSettings />, {
      container: harness!.container,
      client,
    });

    const rollbackBtn = await waitForCondition(
      () => harness!.container.querySelector<HTMLButtonElement>(`[data-testid="rollback-batch-${batchId}"]`),
      { label: "conflict batch rollback button" },
    );
    act(() => {
      rollbackBtn.click();
    });

    const forceCheckbox = await waitForCondition(
      () => document.body.querySelector<HTMLButtonElement>('[data-testid="audit-preview-force-confirm"]'),
      { label: "force confirm checkbox" },
    );
    const confirmBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="audit-preview-confirm-rollback"]');
    expect(confirmBtn?.disabled).toBe(true);

    act(() => {
      forceCheckbox.click();
    });
    await waitForCondition(() => confirmBtn?.disabled === false, { label: "confirm enabled after force check" });

    act(() => {
      confirmBtn?.click();
    });
    await waitForCondition(() => rolledBackBodies.length === 1, { label: "force rollback POST sent" });
    expect(rolledBackBodies[0]).toEqual({ force: true, purgeCreated: false });

    // Returned conflicts keep dialog open and show conflict banner instead of closing / reporting success.
    const conflictBanner = await waitForCondition(
      () => document.body.querySelector('[data-testid="audit-preview-returned-conflicts"]'),
      { label: "returned conflicts banner" },
    );
    expect(conflictBanner.textContent).toContain("Roadmap");
    expect(document.body.querySelector('[data-testid="audit-batch-preview-dialog"]')).not.toBeNull();
  });
});

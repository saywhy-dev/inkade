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

    const rolledBackBatchIds: string[] = [];
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/v1/audit/batches/") && url.endsWith("/rollback") && method === "POST") {
        rolledBackBatchIds.push(url);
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

    await waitForCondition(() => rolledBackBatchIds.length === 1, {
      label: "rollbackBatch POST sent",
    });
    expect(rolledBackBatchIds[0]).toContain(`/api/v1/audit/batches/${batchId}/rollback`);
  });
});

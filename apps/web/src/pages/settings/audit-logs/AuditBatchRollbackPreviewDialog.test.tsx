import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asAuditBatchId,
  asAuditLogId,
  asDocumentId,
} from "@inkade/core";
import type { BatchRollbackPreviewItem, BatchRollbackPreviewResult } from "@inkade/core";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../../test-utils/render-with-app.tsx";
import { AuditBatchRollbackPreviewDialog } from "./AuditBatchRollbackPreviewDialog.tsx";

function makeItem(overrides: Partial<BatchRollbackPreviewItem>): BatchRollbackPreviewItem {
  return {
    auditLogId: asAuditLogId("aud_1"),
    target: { entityType: "document", entityId: asDocumentId("doc_1") },
    targetTitle: "Spec",
    objectType: "document",
    action: "document.update",
    operationType: "update",
    actorKind: "user",
    actorName: "Alice",
    bucket: "reversible",
    compensation: "restore_revision",
    reasonCode: null,
    conflictReason: null,
    latestHumanEditAt: null,
    revisionEvidenceComplete: true,
    alreadyReversed: false,
    createdAt: "2026-12-23T00:00:00.000Z",
    ...overrides,
  };
}

const PREVIEW: BatchRollbackPreviewResult = {
  batchId: asAuditBatchId("bat_i18n_1"),
  actorKinds: ["user"],
  actorNames: ["Alice"],
  callerPermission: "write",
  callerDenyHardDelete: true,
  totalEntries: 3,
  reversible: [
    makeItem({
      auditLogId: asAuditLogId("aud_rev_1"),
      objectType: "document",
      operationType: "soft_delete",
      compensation: "restore_revision",
    }),
    makeItem({
      auditLogId: asAuditLogId("aud_rev_2_ops"),
      targetTitle: "Ops",
      objectType: null,
      operationType: "soft_delete",
      compensation: null,
    }),
  ],
  needsComparison: [
    makeItem({
      auditLogId: asAuditLogId("aud_cmp_1"),
      bucket: "needs_comparison",
      objectType: "task",
      operationType: "move",
      compensation: "move_to_trash",
    }),
  ],
  irreversible: [
    makeItem({
      auditLogId: asAuditLogId("aud_irr_1"),
      bucket: "irreversible",
      objectType: "document",
      operationType: "soft_delete",
      compensation: null,
      reasonCode: "ENTITY_NOT_FOUND",
    }),
  ],
  skippedAlreadyReversedCount: 0,
  hasCreatedDocuments: false,
  createdDocumentCompensation: null,
  redactedCount: 0,
  canExecuteBatch: false,
  blockingReasonCode: "ENTITY_NOT_FOUND",
  generatedAt: "2026-12-23T00:00:00.000Z",
};

describe("AuditBatchRollbackPreviewDialog i18n labels", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("maps objectType, operationType, permission, compensation, and reasonCode to localized labels", async () => {
    harness = installWebDomHarness({ locale: "zh-CN" });
    const handle = await renderWithApp(
      <AuditBatchRollbackPreviewDialog
        batchId={PREVIEW.batchId}
        isError={false}
        isPending={false}
        onClose={() => undefined}
        onConfirmRollback={() => undefined}
        onRetry={() => undefined}
        preview={PREVIEW}
        rollingBack={false}
      />,
      { container: harness.container },
    );
    try {
      await act(async () => {
        await Promise.resolve();
      });
      const text = harness.document.body.textContent ?? "";
      expect(text).toContain("文档");
      expect(text).toContain("软删除");
      expect(text).toContain("恢复历史修订");
      expect(text).toContain("移入回收站");
      expect(text).toContain("目标对象已不存在");
      expect(text).toContain("写");
      expect(text).not.toContain("restore_revision");
      expect(text).not.toContain("soft_delete");
      expect(text).not.toContain("ENTITY_NOT_FOUND");
      expect(text).not.toContain("move_to_trash");
      expect(text).not.toContain("callerPermission");
      expect(text).not.toContain("document");
      expect(text).not.toContain("task");
    } finally {
      await handle.unmount();
    }
  });
});

import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import {
  asAuditBatchId,
  asDocumentId,
  asSpaceId,
  type ImportPreviewItem,
  type ImportPreviewResult,
} from "@inkade/core";
import { act } from "react";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import {
  BackupImportPreviewPanel,
  BackupImportResultPanel,
} from "./BackupImportPreviewPanel.tsx";
import type { ImportCommitResult } from "@inkade/core";

function makeItem(index: number): ImportPreviewItem {
  return {
    sourcePath: `/notes/${index}.md`,
    title: `Note ${index}`,
    kind: "article",
    targetSpaceName: "Research",
    action: "create",
    wikilinksCount: 0,
    attachmentCount: 0,
    tags: [],
    schemaFieldsCount: 0,
  };
}

function makePreview(count: number): ImportPreviewResult {
  return {
    format: "obsidian",
    targetSpaceId: asSpaceId("spc_research"),
    conflictPolicy: "rename",
    totalFiles: count,
    documentsToCreate: count,
    documentsToUpdate: 0,
    documentsSkipped: 0,
    spacesToCreate: 0,
    schemaFieldsToAdd: 0,
    attachmentsToImport: 0,
    wikilinksToRebind: 0,
    warnings: [],
    items: Array.from({ length: count }, (_, index) => makeItem(index)),
  };
}

function makeCommit(count: number): ImportCommitResult {
  return {
    batchId: asAuditBatchId("bat_import_test"),
    format: "obsidian",
    createdDocumentIds: Array.from({ length: count }, (_, index) =>
      asDocumentId(`doc_import_${index}`),
    ),
    updatedDocumentIds: [],
    skippedCount: 0,
    createdSpaceIds: [],
    attachmentIds: [],
    schemaUpdatedSpaceIds: [],
    wikilinksReboundCount: 0,
    warnings: [],
  };
}

async function clickButtonWithText(container: HTMLElement, text: string): Promise<void> {
  const button = Array.from(container.querySelectorAll("button")).find((candidate) =>
    candidate.textContent?.includes(text),
  );
  expect(button).not.toBeNull();
  await act(async () => {
    button!.click();
    await Promise.resolve();
  });
}

describe("Backup import Wave 1A fixes", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  test("preview truncation is visible and can be expanded", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    rendered = await renderWithApp(
      <BackupImportPreviewPanel
        commitLoading={false}
        onBack={() => undefined}
        onCommit={() => undefined}
        previewResult={makePreview(82)}
      />,
    );

    expect(rendered.container.textContent).toContain("Showing the first 80 of 82 preview entries.");
    expect(rendered.container.querySelectorAll("tbody tr")).toHaveLength(80);

    await clickButtonWithText(rendered.container, "Expand all");
    expect(rendered.container.querySelectorAll("tbody tr")).toHaveLength(82);
    expect(rendered.container.textContent).toContain("Collapse");
  });

  test("rollback requires an explicit confirmation before calling the mutation", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let rollbacks = 0;
    rendered = await renderWithApp(
      <BackupImportResultPanel
        commitResult={makeCommit(3)}
        onReset={() => undefined}
        onRollback={() => {
          rollbacks += 1;
        }}
        rollbackLoading={false}
        rolledBack={false}
      />,
    );

    await clickButtonWithText(document.body, "Rollback Entire Batch");
    expect(rollbacks).toBe(0);
    expect(document.body.textContent).toContain("Roll back this import batch?");
    expect(document.body.textContent).toContain("3 documents");

    await clickButtonWithText(document.body, "Roll back batch");
    expect(rollbacks).toBe(1);
  });

  test("renders duplicate warnings and duplicate preview items without duplicate-key errors", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const consoleErrors: string[] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => {
      consoleErrors.push(args.map(String).join(" "));
      origError(...args);
    };
    try {
      const dupPreview: ImportPreviewResult = {
        ...makePreview(2),
        warnings: ["Duplicate heading", "Duplicate heading"],
        items: [makeItem(0), makeItem(0)],
      };
      rendered = await renderWithApp(
        <BackupImportPreviewPanel
          commitLoading={false}
          onBack={() => undefined}
          onCommit={() => undefined}
          previewResult={dupPreview}
        />,
      );
      expect(rendered.container.querySelectorAll("tbody tr")).toHaveLength(2);
      expect(rendered.container.querySelectorAll("ul li")).toHaveLength(2);
      expect(consoleErrors.some((msg) => msg.includes("same key"))).toBe(false);
    } finally {
      console.error = origError;
    }
  });

  test("async rollback keeps confirm dialog open until promise settles", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let resolveRollback!: () => void;
    let calls = 0;
    rendered = await renderWithApp(
      <BackupImportResultPanel
        commitResult={makeCommit(2)}
        onReset={() => undefined}
        onRollback={() => {
          calls += 1;
          return new Promise<void>((resolve) => {
            resolveRollback = resolve;
          });
        }}
        rollbackLoading={false}
        rolledBack={false}
      />,
    );
    await clickButtonWithText(document.body, "Rollback Entire Batch");
    await clickButtonWithText(document.body, "Roll back batch");
    expect(calls).toBe(1);
    expect(document.body.querySelector('[data-testid="import-rollback-confirm-dialog"]')).not.toBeNull();
    await act(async () => {
      resolveRollback();
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitForCondition(
      () => document.body.querySelector('[data-testid="import-rollback-confirm-dialog"]') === null,
      { label: "rollback confirm dialog closed after promise settled" },
    );
  });
});

import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, sha256Hex } from "@inkade/core";
import { inkadeQueryKeys, type WhoAmIScopeResponse } from "@inkade/sdk";
import type { DeadLetterRecord, SyncDiagnosticEntry } from "@inkade/sync-engine";
import { toastManager } from "@inkade/ui";
import { act, createElement } from "react";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { useSyncPermissionRevocationSignal } from "./useSyncPermissionRevocation.ts";

function forbidden(mutationId: string): DeadLetterRecord {
  const local = "local draft";
  return {
    mutationId,
    clientId: "cli_test",
    clientSeq: 1,
    partitionKey: "doc:doc_forbidden",
    dependsOn: [],
    op: {
      op: "prose.patch",
      documentId: asDocumentId("doc_forbidden"),
      baseVersion: 1,
      baseContentSha256: sha256Hex("base"),
      contentMarkdown: local,
      contentSha256: sha256Hex(local),
      referencedAttachmentIds: [],
    },
    errorCode: "FORBIDDEN",
    errorMessage: "token permission \"read\" cannot perform \"write\"",
    failedAt: "2026-12-10T00:00:00.000Z",
    retryable: false,
  };
}

function infoScopeChangeDiagnostic(): SyncDiagnosticEntry {
  return {
    id: "diag_mode_c_scope_change",
    timestamp: "2026-12-10T00:00:00.000Z",
    level: "info",
    phase: "pull",
    message: "Completed Mode C root-container CVR reconciliation after scope change",
  };
}

function whoamiWithPermission(permission: "write" | "read"): WhoAmIScopeResponse {
  return {
    workspaceId: "ws_test" as never,
    principalKind: "user",
    tokenId: null,
    tokenName: "test",
    userId: null,
    scope: { permission, spaceIds: [], includeDescendants: false, denyHardDelete: false },
    visibleSpaces: [],
    effectiveSummary: {} as never,
  };
}

describe("useSyncPermissionRevocationSignal", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("refreshes whoami once and notifies when a FORBIDDEN dead letter appears", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_1", locale: "en-US" });
    const queryClient = createTestQueryClient();
    const originalInvalidate = queryClient.invalidateQueries.bind(queryClient);
    let invalidations = 0;
    queryClient.invalidateQueries = ((...args: Parameters<typeof originalInvalidate>) => {
      invalidations += 1;
      return originalInvalidate(...args);
    });

    const originalToastAdd = toastManager.add.bind(toastManager);
    const toasts: Array<{ title?: unknown; description?: unknown; type?: unknown }> = [];
    toastManager.add = ((options: Parameters<typeof toastManager.add>[0]) => {
      toasts.push({ title: options.title, description: options.description, type: options.type });
      return originalToastAdd(options);
    }) as typeof toastManager.add;

    function Probe({ deadLetters }: { readonly deadLetters: readonly DeadLetterRecord[] }) {
      useSyncPermissionRevocationSignal({ deadLetters, queryClient });
      return createElement("div", { "data-testid": "permission-probe" });
    }

    let handle: Awaited<ReturnType<typeof renderWithApp>> | null = null;
    try {
      handle = await renderWithApp(createElement(Probe, { deadLetters: [] }), {
        container: harness.container,
        queryClient,
      });
      expect(invalidations).toBe(0);
      expect(toasts).toHaveLength(0);

      await handle.rerender(createElement(Probe, { deadLetters: [forbidden("mut_forbidden_1")] }));
      await waitForCondition(
        () => invalidations === 1 && toasts.length === 1,
        { label: "FORBIDDEN dead letter invalidates whoami and emits one toast" },
      );
      expect(toasts[0]?.title).toBe("Write permission revoked");
      expect(toasts[0]?.type).toBe("warning");

      await handle.rerender(createElement(Probe, { deadLetters: [forbidden("mut_forbidden_1")] }));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(toasts).toHaveLength(1);
      expect(invalidations).toBe(1);
    } finally {
      queryClient.invalidateQueries = originalInvalidate;
      toastManager.add = originalToastAdd;
      await handle?.unmount();
    }
  });

  it("stays silent for an info Mode C scope-change diagnostic until whoami really becomes read-only", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_1", locale: "en-US" });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), whoamiWithPermission("write"));
    const originalInvalidate = queryClient.invalidateQueries.bind(queryClient);
    let invalidations = 0;
    queryClient.invalidateQueries = ((...args: Parameters<typeof originalInvalidate>) => {
      invalidations += 1;
      return originalInvalidate(...args);
    });

    const originalToastAdd = toastManager.add.bind(toastManager);
    const toasts: Array<{ title?: unknown; type?: unknown }> = [];
    toastManager.add = ((options: Parameters<typeof toastManager.add>[0]) => {
      toasts.push({ title: options.title, type: options.type });
      return originalToastAdd(options);
    }) as typeof toastManager.add;

    function Probe({ withDiagnostic }: { readonly withDiagnostic: boolean }) {
      useSyncPermissionRevocationSignal({
        deadLetters: [],
        diagnostics: withDiagnostic ? [infoScopeChangeDiagnostic()] : [],
        queryClient,
      });
      return createElement("div", { "data-testid": "permission-probe" });
    }

    let handle: Awaited<ReturnType<typeof renderWithApp>> | null = null;
    try {
      handle = await renderWithApp(createElement(Probe, { withDiagnostic: false }), {
        container: harness.container,
        queryClient,
      });
      expect(toasts).toHaveLength(0);
      expect(invalidations).toBe(0);

      await handle.rerender(createElement(Probe, { withDiagnostic: true }));
      await waitForCondition(() => invalidations === 1, {
        label: "scope-change diagnostic silently invalidates whoami",
      });
      expect(toasts).toHaveLength(0);

      act(() => {
        queryClient.setQueryData(inkadeQueryKeys.whoami(), whoamiWithPermission("write"));
      });
      expect(toasts).toHaveLength(0);

      act(() => {
        queryClient.setQueryData(inkadeQueryKeys.whoami(), whoamiWithPermission("read"));
      });
      await waitForCondition(() => toasts.length === 1, {
        label: "a real write-to-read downgrade emits one warning",
      });
      expect(toasts[0]?.title).toBe("Write permission revoked");
      expect(toasts[0]?.type).toBe("warning");
    } finally {
      queryClient.invalidateQueries = originalInvalidate;
      toastManager.add = originalToastAdd;
      await handle?.unmount();
    }
  });
});

import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, sha256Hex } from "@inkade/core";
import type { DeadLetterRecord } from "@inkade/sync-engine";
import { toastManager } from "@inkade/ui";
import { createElement } from "react";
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
      kind: "document.update_content",
      entityId: asDocumentId("doc_forbidden"),
      baseVersion: 1,
      contentMarkdown: local,
      contentSha256: sha256Hex(local),
    },
    errorCode: "FORBIDDEN",
    errorMessage: "token permission \"read\" cannot perform \"write\"",
    failedAt: "2026-12-10T00:00:00.000Z",
    retryable: false,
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
});

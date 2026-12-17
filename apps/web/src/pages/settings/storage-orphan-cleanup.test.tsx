import "../../test-utils/bootstrap-dom.ts";
import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asSpaceId,
  asWorkspaceId,
  type AttachmentId,
  type AttachmentRecord,
  type EntityAttachmentRecord,
} from "@inkade/core";
import { toastManager } from "@inkade/ui";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type React from "react";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { StorageSettings } from "./StorageSettings.tsx";

const ORPHAN_ID = asAttachmentId("att_p115_previewed_orphan");
const BOUND_A_ID = asAttachmentId("att_p115_bound_a");
const BOUND_B_ID = asAttachmentId("att_p115_bound_b");
const REFERENCED_ID = asAttachmentId("att_p115_markdown_only");
const IN_FLIGHT_ID = asAttachmentId("att_p115_live_lease");
const ORPHAN_BYTES = 41;

function attachment(id: AttachmentId, byteSize: number, claimed: boolean): AttachmentRecord {
  return {
    id,
    workspaceId: asWorkspaceId("ws_default"),
    mimeType: "text/plain",
    byteSize,
    sha256: `sha_${id}`,
    storageKey: `ws_default/${id}`,
    filename: `${id}.txt`,
    extractedText: null,
    extractionStatus: "none",
    uploadedByActorKey: "user:owner",
    createdAt: WEB_TEST_ISO,
    draftLeaseExpiresAt: claimed ? null : WEB_TEST_ISO,
    deletedAt: null,
  };
}

function binding(id: string, attachmentId: AttachmentId): EntityAttachmentRecord {
  return {
    id: id as EntityAttachmentRecord["id"],
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_research"),
    entityType: "document",
    entityId: `doc_p115_${id}`,
    attachmentId,
    role: "inline",
    createdAt: WEB_TEST_ISO,
    deletedAt: null,
  };
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

async function click(el: Element): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
}

async function waitForDom(predicate: () => boolean, label: string, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

describe("StorageSettings orphan preview and cleanup feedback (P1-15)", () => {
  test("confirming the previewed orphan reports skipped claims and refreshes the orphan list to the real remainder", async () => {
    const dom: WebDomHarness = installWebDomHarness({ locale: "zh-CN" });
    const originalAdd = toastManager.add.bind(toastManager);
    const toastTitles: string[] = [];
    toastManager.add = ((options: Parameters<typeof toastManager.add>[0]) => {
      if (typeof options.title === "string") toastTitles.push(options.title);
      return originalAdd(options);
    }) as typeof toastManager.add;

    let orphanStillListed = true;
    const cleanupBodies: string[] = [];
    const allAttachments: readonly AttachmentRecord[] = [
      attachment(BOUND_A_ID, 10, true),
      attachment(BOUND_B_ID, 11, true),
      attachment(REFERENCED_ID, 12, false),
      attachment(IN_FLIGHT_ID, 13, false),
      attachment(ORPHAN_ID, ORPHAN_BYTES, false),
    ];
    const client = createTestInkadeClient((input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          json({
            principalKind: "user",
            userId: "usr_owner",
            workspaceId: "ws_default",
            workspaceRole: "owner",
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false, allowGovernanceMutation: true },
          }),
        );
      }
      if (url.includes("/api/v1/attachments/cleanup-orphans") && method === "POST") {
        cleanupBodies.push(typeof init?.body === "string" ? init.body : "");
        orphanStillListed = false;
        return Promise.resolve(
          json({
            deletedCount: 0,
            freedBytes: 0,
            deletedIds: [],
            skippedCount: 1,
            skippedIds: [ORPHAN_ID],
          }),
        );
      }
      if (url.includes("orphanOnly=true")) {
        return Promise.resolve(
          json({ attachments: orphanStillListed ? [attachment(ORPHAN_ID, ORPHAN_BYTES, false)] : [] }),
        );
      }
      if (url.endsWith("/api/v1/attachments")) {
        return Promise.resolve(
          json({
            attachments: orphanStillListed
              ? allAttachments
              : allAttachments.filter((item) => item.id !== ORPHAN_ID),
          }),
        );
      }
      if (url.includes("/api/v1/entity-attachments")) {
        return Promise.resolve(
          json({
            attachments: [
              binding("eat_p115_a", BOUND_A_ID),
              binding("eat_p115_b", BOUND_B_ID),
            ],
          }),
        );
      }
      if (url.includes("/api/v1/workspace/storage-buckets")) {
        return Promise.resolve(
          json({
            articleCount: 2,
            outlineCount: 0,
            clipCount: 0,
            totalDocumentCount: 2,
            trashedDocumentCount: 0,
            indexedCount: 2,
            attachmentCount: 5,
            attachmentBytes: 87,
            contentBytes: 128,
            totalUsedBytes: 215,
            quotaLimitBytes: 1048576,
            usedRatio: 0.0002,
            remainingPercent: 99.9,
            buckets: [],
          }),
        );
      }
      return Promise.resolve(json({ ok: true }));
    });

    let app: Awaited<ReturnType<typeof renderWithApp>> | undefined;
    try {
      dom.window.scrollTo = () => {};
      globalThis.scrollTo = () => {};
      const rootRoute = createRootRoute({ component: () => <StorageSettings /> });
      const router = createRouter({
        routeTree: rootRoute,
        history: createMemoryHistory({ initialEntries: ["/settings"] }),
      });
      await router.load();
      const ui: React.ReactElement = <RouterProvider router={router} />;
      app = await renderWithApp(ui, { client, container: dom.container });
      await waitForDom(
        () => dom.container.textContent?.includes("仅孤儿 (1)") ?? false,
        "authoritative orphan preview",
      );

      const openButton = Array.from(dom.container.querySelectorAll("button")).find(
        (button) => button.textContent?.includes("清理孤儿附件") && !button.disabled,
      );
      expect(openButton).toBeDefined();
      await click(openButton!);

      await waitForDom(
        () => Boolean(dom.document.querySelector('[role="alertdialog"]')),
        "cleanup confirmation dialog",
      );
      const confirmButton = Array.from(
        dom.document.querySelectorAll('[role="alertdialog"] button'),
      ).find((button) => button.textContent?.includes("清理孤儿附件"));
      expect(confirmButton).toBeDefined();
      await click(confirmButton!);

      await waitForDom(
        () => cleanupBodies.length === 1 && !orphanStillListed,
        "cleanup request and refreshed orphan list",
      );
      expect(JSON.parse(cleanupBodies[0] ?? "{}")).toEqual({ attachmentIds: [ORPHAN_ID] });
      expect(toastTitles.join(" ")).toContain("跳过 1");
      await waitForDom(
        () => dom.container.textContent?.includes("仅孤儿 (0)") ?? false,
        "orphan list matches the real remainder",
      );
    } finally {
      await app?.unmount();
      toastManager.add = originalAdd;
      dom.cleanup();
    }
  });
});

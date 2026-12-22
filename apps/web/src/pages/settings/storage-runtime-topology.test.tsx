import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asSpaceId,
  type StorageBucketsResponse,
  type WorkspaceRuntimeTopology,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type React from "react";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../../test-utils/factories.ts";
import {
  renderWithApp,
  type RenderedAppHandle,
} from "../../test-utils/render-with-app.tsx";
import { StorageSettings } from "./StorageSettings.tsx";

let harness: WebDomHarness | null = null;
let rendered: RenderedAppHandle | null = null;

afterEach(async () => {
  await rendered?.unmount();
  rendered = null;
  harness?.cleanup();
  harness = null;
});

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function makeBuckets(runtimeTopology?: WorkspaceRuntimeTopology): StorageBucketsResponse {
  return {
    articleCount: 2,
    outlineCount: 0,
    clipCount: 0,
    totalDocumentCount: 2,
    trashedDocumentCount: 0,
    indexedCount: 2,
    attachmentCount: 0,
    attachmentBytes: 0,
    contentBytes: 128,
    totalUsedBytes: 128,
    quotaLimitBytes: 1024 * 1024,
    usedRatio: 128 / (1024 * 1024),
    remainingPercent: 99.9,
    buckets: [],
    ...(runtimeTopology ? { runtimeTopology } : {}),
  };
}

function makeClient(buckets: StorageBucketsResponse, admin: boolean) {
  return createTestInkadeClient((input) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/api/v1/whoami")) {
      return Promise.resolve(
        json(
          admin
            ? {
                principalKind: "user",
                userId: "usr_owner",
                workspaceId: "ws_default",
                workspaceRole: "owner",
                scope: {
                  permission: "admin",
                  spaceIds: "*",
                  includeDescendants: true,
                  denyHardDelete: false,
                  allowGovernanceMutation: true,
                },
              }
            : {
                principalKind: "user",
                userId: "usr_member",
                workspaceId: "ws_default",
                workspaceRole: "member",
                scope: {
                  permission: "read",
                  spaceIds: [asSpaceId("spc_research")],
                  includeDescendants: true,
                  denyHardDelete: true,
                },
              },
        ),
      );
    }
    if (url.includes("/api/v1/workspace/storage-buckets")) return Promise.resolve(json(buckets));
    if (url.includes("/api/v1/attachments")) return Promise.resolve(json({ attachments: [] }));
    if (url.includes("/api/v1/entity-attachments")) return Promise.resolve(json({ attachments: [] }));
    return Promise.resolve(json({}));
  });
}

async function mountStorageSettings(buckets: StorageBucketsResponse, admin: boolean): Promise<void> {
  if (!harness) throw new Error("harness not installed");
  harness.window.scrollTo = () => {};
  globalThis.scrollTo = () => {};
  const rootRoute = createRootRoute({ component: () => <StorageSettings /> });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/settings"] }),
  });
  await router.load();
  const ui: React.ReactElement = <RouterProvider router={router} />;
  rendered = await renderWithApp(ui, {
    container: harness.container,
    client: makeClient(buckets, admin),
  });
}

describe("StorageSettings read-only runtime topology card", () => {
  it("renders S3/remote topology, queue breakdowns, failed attention badge, and includes topology in diagnostics copy", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const buckets = makeBuckets({
      blobDriver: "s3",
      blobBucket: "inkade-prod-bucket",
      workerMode: "remote",
      pendingFtsJobs: 2,
      failedFtsJobs: 1,
      pendingWorkerJobs: 3,
      leasedWorkerJobs: 1,
      failedWorkerJobs: 2,
    });
    let copiedText = "";
    Object.defineProperty(harness.window.navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (value: string) => {
          copiedText = value;
          return Promise.resolve();
        },
      },
    });
    await mountStorageSettings(buckets, true);

    const card = await waitForCondition(
      () => harness!.container.querySelector<HTMLElement>('[data-testid="storage-runtime-topology-card"]'),
      { label: "runtime topology card" },
    );
    const text = card.textContent ?? "";
    expect(text).toContain(enUS.settings.runtimeTopologyCardTitle);
    expect(text).toContain(enUS.settings.runtimeTopologyDriverS3);
    expect(text).toContain("inkade-prod-bucket");
    expect(text).toContain(enUS.settings.runtimeTopologyWorkerRemote);
    expect(text).toContain("FTS 2 · Worker 4");
    expect(text).toContain("FTS 1 · Worker 2");
    expect(text).toContain(enUS.settings.runtimeTopologyStatusAttention);

    const copyButton = Array.from(
      harness.container.querySelectorAll<HTMLButtonElement>("button"),
    ).find((button) => button.getAttribute("aria-label") === enUS.settings.copyDiagnosticsBtn);
    expect(copyButton).toBeDefined();
    await act(async () => {
      copyButton!.click();
      await Promise.resolve();
    });
    await waitForCondition(() => (copiedText.length > 0 ? true : null), {
      label: "diagnostics copied",
    });
    expect(copiedText).toContain('"runtimeTopology"');
    expect(copiedText).toContain("inkade-prod-bucket");
  });

  it("renders Local/Embedded healthy topology without a bucket badge", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    await mountStorageSettings(
      makeBuckets({
        blobDriver: "local",
        workerMode: "embedded",
        pendingFtsJobs: 0,
        failedFtsJobs: 0,
        pendingWorkerJobs: 0,
        leasedWorkerJobs: 0,
        failedWorkerJobs: 0,
      }),
      true,
    );

    const card = await waitForCondition(
      () => harness!.container.querySelector<HTMLElement>('[data-testid="storage-runtime-topology-card"]'),
      { label: "runtime topology card" },
    );
    const text = card.textContent ?? "";
    expect(text).toContain(enUS.settings.runtimeTopologyDriverLocal);
    expect(text).toContain(enUS.settings.runtimeTopologyWorkerEmbedded);
    expect(text).toContain(enUS.settings.runtimeTopologyStatusHealthy);
    expect(text).not.toContain(enUS.settings.runtimeTopologyStatusAttention);
    expect(text).not.toContain("inkade-prod-bucket");
  });

  it("does not render the card for non-admin responses or responses without runtimeTopology", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    await mountStorageSettings(makeBuckets(), false);
    await waitForCondition(
      () => harness!.container.querySelector('[aria-label="Workspace storage breakdown"]'),
      { label: "storage buckets loaded for non-admin" },
    );
    expect(
      harness.container.querySelector('[data-testid="storage-runtime-topology-card"]'),
    ).toBeNull();

    await rendered?.unmount();
    rendered = null;
    await mountStorageSettings(makeBuckets(), true);
    await waitForCondition(
      () => harness!.container.querySelector('[aria-label="Workspace storage breakdown"]'),
      { label: "storage buckets loaded without runtimeTopology" },
    );
    expect(
      harness.container.querySelector('[data-testid="storage-runtime-topology-card"]'),
    ).toBeNull();
  });
});

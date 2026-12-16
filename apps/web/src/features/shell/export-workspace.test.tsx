import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { ToastProvider, toastManager } from "@inkade/ui";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../../test-utils/factories.ts";
import {
  useExportWorkspaceZip,
  type UseExportWorkspaceZipResult,
} from "./export-workspace.ts";

let harness: WebDomHarness | null = null;
let root: Root | null = null;
const originalToastAdd = toastManager.add;
let toastCalls: Array<{ readonly type?: string }> = [];

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function zipResponse(completeness: "complete" | "partial"): Response {
  return new Response(new Uint8Array([0x50, 0x4b, 0x05, 0x06]), {
    status: 200,
    headers: {
      "content-type": "application/zip",
      "X-Inkade-Export-Completeness": completeness,
      "X-Inkade-Export-Attachments-Count": "4",
      "X-Inkade-Export-Missing-Attachments-Count": completeness === "partial" ? "2" : "0",
      "X-Inkade-Export-Documents-Count": "7",
    },
  });
}

async function setup(completeness: "complete" | "partial"): Promise<{
  readonly receipt: () => UseExportWorkspaceZipResult;
}> {
  harness = installWebDomHarness({ url: "http://localhost/" });
  toastCalls = [];
  toastManager.add = ((options: { readonly type?: string }) => {
    toastCalls.push(options);
    return "";
  }) as unknown as typeof toastManager.add;
  const client = createTestInkadeClient((input) =>
    Promise.resolve(
      requestUrl(input).includes("/api/v1/export/zip")
        ? zipResponse(completeness)
        : new Response("{}", {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
    ),
  );
  let latest: UseExportWorkspaceZipResult | null = null;
  function Probe(): null {
    latest = useExportWorkspaceZip();
    return null;
  }
  await act(async () => {
    root = createRoot(harness!.container);
    root.render(
      <InkadeSdkProvider client={client}>
        <ToastProvider>
          <Probe />
        </ToastProvider>
      </InkadeSdkProvider>,
    );
    await Promise.resolve();
  });
  return { receipt: () => latest! };
}

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
      await Promise.resolve();
    });
    root = null;
  }
  toastManager.add = originalToastAdd;
  harness?.cleanup();
  harness = null;
});

describe("useExportWorkspaceZip receipt headers", () => {
  test("partial completeness shows a warning toast, never a complete-backup success", async () => {
    const { receipt } = await setup("partial");
    await act(async () => {
      await receipt().exportZip();
    });

    const types = toastCalls.map((call) => call.type);
    expect(types).toContain("warning");
    expect(types).not.toContain("success");
    expect(receipt().lastReceipt?.completeness).toBe("partial");
    expect(receipt().lastReceipt?.missingAttachmentsCount).toBe(2);
  });

  test("complete completeness reports document and attachment counts", async () => {
    const { receipt } = await setup("complete");
    await act(async () => {
      await receipt().exportZip();
    });

    const types = toastCalls.map((call) => call.type);
    expect(types).toContain("success");
    expect(types).not.toContain("warning");
    expect(receipt().lastReceipt?.completeness).toBe("complete");
    expect(receipt().lastReceipt?.documentCount).toBe(7);
    expect(receipt().lastReceipt?.attachmentsCount).toBe(4);
  });
});

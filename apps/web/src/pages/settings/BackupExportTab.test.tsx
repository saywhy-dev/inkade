import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { BackupExportRow } from "./BackupExportTab.tsx";

let harness: WebDomHarness | null = null;
let rendered: RenderedAppHandle | null = null;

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

async function renderExportRow(completeness: "complete" | "partial"): Promise<string> {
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
  rendered = await renderWithApp(<BackupExportRow />, { client });
  const button = rendered.container.querySelector("button");
  expect(button).not.toBeNull();
  await act(async () => {
    button!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return rendered.container.textContent ?? "";
}

afterEach(async () => {
  if (rendered) {
    await rendered.unmount();
    rendered = null;
  }
  harness?.cleanup();
  harness = null;
});

describe("BackupExportRow receipt banner", () => {
  test("partial archive shows the missing-attachment warning, never the complete receipt", async () => {
    harness = installWebDomHarness({ url: "http://localhost/" });
    const text = await renderExportRow("partial");
    expect(text).toContain("部分导出（缺失 2 件附件）");
    expect(text).not.toContain("导出回执：");
  });

  test("complete archive shows the document and attachment receipt with truthful backup scope", async () => {
    harness = installWebDomHarness({ url: "http://localhost/" });
    const text = await renderExportRow("complete");
    expect(text).toContain("导出回执：7 篇文档与 4 件附件");
    expect(text).toContain("完整灾备请使用 SQLite 数据库备份");
    expect(text).not.toContain("部分导出（缺失");
  });
});

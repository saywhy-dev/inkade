import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId } from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../../test-utils/render-with-app.tsx";
import { SplitPaneHeader } from "./SplitPaneHeader.tsx";

describe("SplitPaneHeader empty option behavior (INK-L3-02)", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("clears splitDocId and falls back to daily mode when selecting the empty option", async () => {
    harness = installWebDomHarness({ locale: "zh-CN" });

    const docId = asDocumentId("doc_welcome_1");
    const docIdCalls: Array<string | null> = [];
    const modeCalls: Array<"doc" | "daily"> = [];

    const handle = await renderWithApp(
      <SplitPaneHeader
        activeSwapTargetDocId={docId}
        dailyDocTitle="Daily · 2026-12-06"
        isPrimaryDailyToday={false}
        onChangeSplitDocId={(next) => {
          docIdCalls.push(next);
        }}
        onChangeSplitMode={(mode) => {
          modeCalls.push(mode);
        }}
        onClose={() => {}}
        onSwapPrimary={() => {}}
        pickerOptions={[{ value: docId, label: "Welcome to Inkade" }]}
        splitDocId={docId}
        splitMode="doc"
      />,
      { container: harness.container },
    );

    try {
      const body = harness.document.body;
      const trigger = await waitForCondition(
        () => body.querySelector<HTMLButtonElement>('[data-slot="trigger"]'),
        { label: "split pane select trigger" },
      );

      await act(async () => {
        trigger.click();
        await Promise.resolve();
      });

      const emptyOption = await waitForCondition(
        () => body.querySelector<HTMLElement>('[role="option"]'),
        { label: "empty option in split pane select" },
      );

      await act(async () => {
        emptyOption.click();
        await Promise.resolve();
      });

      expect(docIdCalls).toEqual([null]);
      expect(modeCalls).toEqual(["daily"]);
    } finally {
      await handle.unmount();
    }
  });
});

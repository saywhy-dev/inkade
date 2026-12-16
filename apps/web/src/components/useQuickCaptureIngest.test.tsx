import "../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asSpaceId } from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { QUICK_CAPTURE_STORAGE_KEYS } from "../features/capture/quick-capture-storage.ts";
import { useQuickCaptureFormState } from "./useQuickCaptureIngest.ts";

type FormState = ReturnType<typeof useQuickCaptureFormState>;

const noopSetUi = (): void => undefined;

describe("useQuickCaptureFormState draft persistence", () => {
  let harness: WebDomHarness;

  beforeEach(() => {
    harness = installWebDomHarness();
    harness.window.localStorage.clear();
  });

  afterEach(() => {
    harness.window.localStorage.clear();
    harness.cleanup();
  });

  function renderForm(open: boolean, stateRef: { current: FormState | null }) {
    function Probe(): null {
      stateRef.current = useQuickCaptureFormState({
        open,
        prefill: null,
        defaultInboxSpaceId: asSpaceId("spc_inbox"),
        defaultWritableSpaceId: asSpaceId("spc_research"),
        setUi: noopSetUi,
      });
      return null;
    }
    return renderWithApp(<Probe />);
  }

  test("keystrokes do not synchronously stringify the draft into localStorage", async () => {
    const stateRef: { current: FormState | null } = { current: null };
    const rendered = await renderForm(true, stateRef);
    const draftKey = QUICK_CAPTURE_STORAGE_KEYS.draft;

    await act(async () => {
      stateRef.current!.setValue("text", "pasted article body ".repeat(2000), {
        shouldDirty: true,
      });
      await Promise.resolve();
    });

    // The full 40k-character draft is not stringified inside the keystroke's commit.
    expect(harness.window.localStorage.getItem(draftKey)).toBeNull();

    await waitForCondition(
      () => (harness.window.localStorage.getItem(draftKey) ?? "").includes("pasted article body"),
      { timeoutMs: 3000 },
    );

    await rendered.unmount();
  });

  test("unmount flushes the last pending draft instead of dropping it", async () => {
    const stateRef: { current: FormState | null } = { current: null };
    const rendered = await renderForm(true, stateRef);

    await act(async () => {
      stateRef.current!.setValue("text", "last few keystrokes", { shouldDirty: true });
      await Promise.resolve();
    });
    expect(harness.window.localStorage.getItem(QUICK_CAPTURE_STORAGE_KEYS.draft)).toBeNull();

    await rendered.unmount();

    const stored = harness.window.localStorage.getItem(QUICK_CAPTURE_STORAGE_KEYS.draft);
    expect(stored).toContain("last few keystrokes");
  });

  test("discardDraft cancels pending persist and clears structured fields without close-flush resurrection", async () => {
    const stateRef: { current: FormState | null } = { current: null };
    const rendered = await renderForm(true, stateRef);
    const draftKey = QUICK_CAPTURE_STORAGE_KEYS.draft;

    await act(async () => {
      stateRef.current!.setValue("title", "Old draft", { shouldDirty: true });
      stateRef.current!.setValue("text", "Old body", { shouldDirty: true });
      stateRef.current!.setValue("projectId", "prj_old", { shouldDirty: true });
      stateRef.current!.setValue("scheduledDate", "2026-12-05", { shouldDirty: true });
      stateRef.current!.setValue("priority", "p1", { shouldDirty: true });
      await Promise.resolve();
    });

    act(() => {
      stateRef.current!.discardDraft();
    });
    expect(harness.window.localStorage.getItem(draftKey)).toBeNull();
    expect(stateRef.current!.getValues()).toMatchObject({
      title: "",
      text: "",
      projectId: "",
      scheduledDate: "",
      priority: "none",
    });

    // Unmount runs the close-path flush; the canceled debounce must not write the old draft back.
    await rendered.unmount();
    expect(harness.window.localStorage.getItem(draftKey)).toBeNull();
  });
});

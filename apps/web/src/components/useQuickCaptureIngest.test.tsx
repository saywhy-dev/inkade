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
import { quickCaptureDraftStorageKey } from "../features/capture/quick-capture-storage.ts";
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

  function renderForm(open: boolean, stateRef: { current: FormState | null }, workspaceId?: string | null) {
    function Probe(): null {
      stateRef.current = useQuickCaptureFormState({
        open,
        prefill: null,
        defaultInboxSpaceId: asSpaceId("spc_inbox"),
        defaultWritableSpaceId: asSpaceId("spc_research"),
        setUi: noopSetUi,
        ...(workspaceId !== undefined ? { workspaceId } : {}),
      });
      return null;
    }
    return renderWithApp(<Probe />);
  }

  test("keystrokes do not synchronously stringify the draft into localStorage", async () => {
    const stateRef: { current: FormState | null } = { current: null };
    const rendered = await renderForm(true, stateRef);
    const draftKey = quickCaptureDraftStorageKey();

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
    expect(harness.window.localStorage.getItem(quickCaptureDraftStorageKey())).toBeNull();

    await rendered.unmount();

    const stored = harness.window.localStorage.getItem(quickCaptureDraftStorageKey());
    expect(stored).toContain("last few keystrokes");
  });

  test("discardDraft cancels pending persist and clears structured fields without close-flush resurrection", async () => {
    const stateRef: { current: FormState | null } = { current: null };
    const rendered = await renderForm(true, stateRef);
    const draftKey = quickCaptureDraftStorageKey();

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

  test("F-P2-19: clearDraftAfterCommit prevents <400ms close-flush resurrection while subsequent edits persist", async () => {
    const stateRef: { current: FormState | null } = { current: null };
    const rendered = await renderForm(true, stateRef, "ws_commit");
    const draftKey = quickCaptureDraftStorageKey("ws_commit");

    await act(async () => {
      stateRef.current!.setValue("title", "Committed note", { shouldDirty: true });
      stateRef.current!.setValue("text", "Committed body", { shouldDirty: true });
      await Promise.resolve();
    });
    act(() => {
      stateRef.current!.clearDraftAfterCommit();
    });
    expect(harness.window.localStorage.getItem(draftKey)).toBeNull();

    await rendered.unmount();
    expect(harness.window.localStorage.getItem(draftKey)).toBeNull();

    // Fresh open (e.g. Create more) accepts and persists new draft values cleanly
    const stateRef2: { current: FormState | null } = { current: null };
    const rendered2 = await renderForm(true, stateRef2, "ws_commit");
    await act(async () => {
      stateRef2.current!.setValue("title", "Next note", { shouldDirty: true });
      await Promise.resolve();
    });
    await rendered2.unmount();
    expect(harness.window.localStorage.getItem(draftKey)).toContain("Next note");
  });

  test("F-P1-10: switching workspaceId re-hydrates that workspace's draft", async () => {
    harness.window.localStorage.setItem(
      quickCaptureDraftStorageKey("ws_one"),
      JSON.stringify({
        intent: "note",
        destination: "inbox",
        spaceId: "spc_research",
        title: "WS One Title",
        text: "WS One Body",
        sourceUrl: "",
        tagsText: "",
        captureAsTodo: false,
        markForAde: false,
      }),
    );
    harness.window.localStorage.setItem(
      quickCaptureDraftStorageKey("ws_two"),
      JSON.stringify({
        intent: "note",
        destination: "inbox",
        spaceId: "spc_research",
        title: "WS Two Title",
        text: "WS Two Body",
        sourceUrl: "",
        tagsText: "",
        captureAsTodo: false,
        markForAde: false,
      }),
    );

    const stateRef: { current: FormState | null } = { current: null };
    function SwitchProbe({ wsId }: { readonly wsId: string }): null {
      stateRef.current = useQuickCaptureFormState({
        open: true,
        prefill: null,
        defaultInboxSpaceId: asSpaceId("spc_inbox"),
        defaultWritableSpaceId: asSpaceId("spc_research"),
        setUi: noopSetUi,
        workspaceId: wsId,
      });
      return null;
    }
    const rendered = await renderWithApp(<SwitchProbe wsId="ws_one" />);
    expect(stateRef.current?.getValues("title")).toBe("WS One Title");
    await rendered.rerender(<SwitchProbe wsId="ws_two" />);
    expect(stateRef.current?.getValues("title")).toBe("WS Two Title");
    await rendered.unmount();
  });
});

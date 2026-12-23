import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { asThreadBindingId, type AgentSteeringMode, type ThreadBindingId } from "@inkade/core";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { usePreferencesStore } from "../shell/preferences-store.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { ThreadSteeringBar } from "./ThreadSteeringBar.tsx";

function makeBinding() {
  return {
    id: asThreadBindingId("thb_steering_1"),
    documentId: "doc_steering_1",
    adeKind: "codex",
    title: "Running thread",
    status: "running",
    steeringQueue: [],
  } as never;
}

function pressEnter(
  input: HTMLInputElement,
  options: { readonly isComposing: boolean; readonly metaKey?: boolean },
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
    isComposing: options.isComposing,
    metaKey: options.metaKey ?? false,
  });
  input.dispatchEvent(event);
  return event;
}

describe("ThreadSteeringBar IME guard", () => {
  let harness: WebDomHarness;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
  });

  afterEach(() => {
    usePreferencesStore.getState().updatePreferences({ layout: { sendMessageKey: "mod-enter" } });
  });

  afterEach(() => {
    harness.cleanup();
  });

  test("Enter that confirms an IME candidate never sends the steering note", async () => {
    const onSubmit = mock(
      (_payload: {
        readonly bindingId: ThreadBindingId;
        readonly text: string;
        readonly mode: AgentSteeringMode;
      }) => undefined,
    );
    const rendered = await renderWithApp(
      <ThreadSteeringBar
        binding={makeBinding()}
        draft="修复登录"
        mode="queued"
        onDraftChange={() => undefined}
        onSubmit={onSubmit}
        onToggleMode={() => undefined}
      />,
    );
    const input = await (async () => {
      for (let i = 0; i < 20; i += 1) {
        const found = rendered.container.querySelector<HTMLInputElement>("input");
        if (found) return found;
        await act(async () => {
          await Promise.resolve();
        });
      }
      throw new Error("steering input not rendered");
    })();

    await act(async () => {
      pressEnter(input, { isComposing: true });
      await Promise.resolve();
    });
    expect(onSubmit).not.toHaveBeenCalled();

    // Default preference is `mod-enter`: a bare Enter must NOT submit (it inserts a newline).
    await act(async () => {
      pressEnter(input, { isComposing: false });
      await Promise.resolve();
    });
    expect(onSubmit).not.toHaveBeenCalled();

    await act(async () => {
      pressEnter(input, { isComposing: false, metaKey: true });
      await Promise.resolve();
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(rendered.container.textContent).not.toContain("Interrupt");
    expect(onSubmit.mock.calls[0]).toEqual([
      { bindingId: asThreadBindingId("thb_steering_1"), text: "修复登录", mode: "queued" },
    ]);

    await rendered.unmount();
  });

  test("`enter` preference submits on bare Enter and keeps Shift+Enter for line breaks", async () => {
    usePreferencesStore.getState().updatePreferences({ layout: { sendMessageKey: "enter" } });
    const onSubmit = mock(() => undefined);
    const rendered = await renderWithApp(
      <ThreadSteeringBar
        binding={makeBinding()}
        draft="发送这条"
        mode="queued"
        onDraftChange={() => undefined}
        onSubmit={onSubmit}
        onToggleMode={() => undefined}
      />,
    );
    const input = await (async () => {
      for (let i = 0; i < 20; i += 1) {
        const found = rendered.container.querySelector<HTMLInputElement>("input");
        if (found) return found;
        await act(async () => {
          await Promise.resolve();
        });
      }
      throw new Error("steering input not rendered");
    })();

    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, shiftKey: true }),
      );
      await Promise.resolve();
    });
    expect(onSubmit).not.toHaveBeenCalled();

    await act(async () => {
      pressEnter(input, { isComposing: false });
      await Promise.resolve();
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);

    await rendered.unmount();
  });
});

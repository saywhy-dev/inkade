import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { asThreadBindingId } from "@inkade/core";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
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

function pressEnter(input: HTMLInputElement, options: { readonly isComposing: boolean }): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
    isComposing: options.isComposing,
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
    harness.cleanup();
  });

  test("Enter that confirms an IME candidate never sends the steering note", async () => {
    const onSubmit = mock(() => undefined);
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

    await act(async () => {
      pressEnter(input, { isComposing: false });
      await Promise.resolve();
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);

    await rendered.unmount();
  });
});

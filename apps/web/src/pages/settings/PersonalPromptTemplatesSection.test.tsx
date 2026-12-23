import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { cloneDefaultPersonalPromptTemplates } from "@inkade/core/pure";
import { act } from "react";
import { usePreferencesStore } from "../../features/shell/preferences-store.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { PersonalPromptTemplatesSection } from "./PersonalPromptTemplatesSection.tsx";

function setInputValue(el: Element, value: string): void {
  const input =
    el.tagName === "INPUT" || el.tagName === "TEXTAREA"
      ? el
      : (el.querySelector("input, textarea") ?? el);
  const proto = input.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("PersonalPromptTemplatesSection", () => {
  let harness: WebDomHarness | null = null;
  let mounted: RenderedAppHandle | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
    usePreferencesStore.getState().updatePreferences({
      personalPrompts: { templates: cloneDefaultPersonalPromptTemplates() },
    });
  });

  afterEach(async () => {
    if (mounted) {
      await mounted.unmount();
      mounted = null;
    }
    harness?.cleanup();
    harness = null;
  });

  it("renders default proofread/outline/quiz templates with isolation note and supports add/edit/delete/reset", async () => {
    const client = createTestInkadeClient();
    mounted = await renderWithApp(<PersonalPromptTemplatesSection />, {
      container: harness!.container,
      client,
    });

    const section = harness!.container.querySelector('[data-testid="personal-prompts-section"]');
    expect(section).not.toBeNull();
    expect(section?.textContent).toContain("Workspace Document Templates");
    expect(section?.textContent).toContain("Web Clipper Templates");
    expect(section?.querySelector('[data-testid="personal-prompt-row-ppt_proofread"]')).not.toBeNull();
    expect(section?.querySelector('[data-testid="personal-prompt-row-ppt_outline"]')).not.toBeNull();
    expect(section?.querySelector('[data-testid="personal-prompt-row-ppt_quiz"]')).not.toBeNull();
    const rowBadgeTexts = ["ppt_proofread", "ppt_outline", "ppt_quiz"].map((id) => {
      const header = section?.querySelector(`[data-testid="personal-prompt-row-${id}"] .flex.items-center.gap-2`);
      return header?.children[1]?.textContent?.trim();
    });
    expect(rowBadgeTexts).toEqual(["Proofread", "Outline", "Quiz"]);

    // Add a new personal prompt template.
    act(() => {
      harness!.container.querySelector<HTMLButtonElement>('[data-testid="personal-prompts-add-btn"]')?.click();
    });
    const titleInput = harness!.container.querySelector<HTMLInputElement>('[data-testid="personal-prompt-title-input"]');
    const bodyInput = harness!.container.querySelector<HTMLTextAreaElement>('[data-testid="personal-prompt-body-input"]');
    act(() => {
      setInputValue(titleInput!, "TL;DR");
      setInputValue(bodyInput!, "Summarize into 2 crisp sentences.");
      harness!.container.querySelector<HTMLButtonElement>('[data-testid="personal-prompt-save-btn"]')?.click();
    });
    await waitForCondition(
      () => usePreferencesStore.getState().preferences.personalPrompts.templates.length === 4,
      { label: "template added" },
    );

    // Edit an existing default template.
    act(() => {
      harness!.container.querySelector<HTMLButtonElement>('[data-testid="personal-prompt-edit-ppt_proofread"]')?.click();
    });
    act(() => {
      setInputValue(
        harness!.container.querySelector<HTMLInputElement>('[data-testid="personal-prompt-title-input"]')!,
        "Deep Proofread",
      );
      harness!.container.querySelector<HTMLButtonElement>('[data-testid="personal-prompt-save-btn"]')?.click();
    });
    await waitForCondition(
      () =>
        usePreferencesStore
          .getState()
          .preferences.personalPrompts.templates.some((t) => t.title === "Deep Proofread"),
      { label: "template edited" },
    );

    // Delete quiz template.
    act(() => {
      harness!.container.querySelector<HTMLButtonElement>('[data-testid="personal-prompt-delete-ppt_quiz"]')?.click();
    });
    await waitForCondition(
      () =>
        !usePreferencesStore
          .getState()
          .preferences.personalPrompts.templates.some((t) => t.id === "ppt_quiz"),
      { label: "template deleted" },
    );

    // Reset defaults restores all 3 original templates.
    act(() => {
      harness!.container.querySelector<HTMLButtonElement>('[data-testid="personal-prompts-reset-btn"]')?.click();
    });
    await waitForCondition(
      () =>
        usePreferencesStore.getState().preferences.personalPrompts.templates.length === 3 &&
        usePreferencesStore
          .getState()
          .preferences.personalPrompts.templates.some((t) => t.id === "ppt_quiz"),
      { label: "defaults restored" },
    );
  });
});

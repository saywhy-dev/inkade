import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../../test-utils/render-with-app.tsx";
import { TaskComposerTokenChips } from "./TaskComposerTokenChips.tsx";
import { TaskComposer } from "./TaskComposer.tsx";
import type { TaskComposerSubmitPayload } from "./useTaskComposerState.ts";

type KeyInit = { readonly key: string; readonly keyCode?: number; readonly isComposing?: boolean };

function dispatchKeydown(element: Element, init: KeyInit): void {
  const event = new KeyboardEvent("keydown", { key: init.key, bubbles: true, cancelable: true });
  if (init.keyCode !== undefined) {
    Object.defineProperty(event, "keyCode", { configurable: true, get: () => init.keyCode });
  }
  if (init.isComposing !== undefined) {
    Object.defineProperty(event, "isComposing", { configurable: true, get: () => init.isComposing });
  }
  element.dispatchEvent(event);
}

async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    descriptor?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
}

function chipFor(container: HTMLElement, kind: string): HTMLElement {
  const chip = container.querySelector<HTMLElement>(`[data-token-kind="${kind}"]`);
  if (!chip) throw new Error(`Expected a ${kind} token chip`);
  return chip;
}

describe("TaskComposer", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  test("parses quick syntax live and dismissing a chip keeps the phrase in the submitted title", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const submitted: TaskComposerSubmitPayload[] = [];
    const handle = await renderWithApp(
      <TaskComposer
        onSubmit={(payload) => {
          submitted.push(payload);
        }}
        referenceDate="2026-12-12"
        submitLabel="Add"
        variant="inline"
      />,
      { container: harness.container },
    );
    try {
      const input = harness.container.querySelector<HTMLInputElement>("input");
      if (!input) throw new Error("Expected the composer title input");
      // Spec scenario: `明天` glued to following CJC text still surfaces a dismissible date chip.
      await typeInto(input, "阅读 1984 明天开会讨论 !p1");

      const strip = harness.container.querySelector('[data-testid="quick-syntax-preview"]');
      expect(strip).not.toBeNull();
      expect(strip!.textContent).toContain("P1");
      expect(chipFor(harness.container, "scheduledDate").getAttribute("data-token-kind")).toBe(
        "scheduledDate",
      );

      const dismiss = chipFor(harness.container, "scheduledDate").querySelector<HTMLButtonElement>("button");
      await act(async () => {
        dismiss?.click();
        await Promise.resolve();
      });

      // Dismissed chip stays visible (strikethrough) so the decision is reversible.
      expect(chipFor(harness.container, "scheduledDate").dataset["dismissed"]).toBe("true");

      await act(async () => {
        dispatchKeydown(input, { key: "Enter" });
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(submitted).toHaveLength(1);
      expect(submitted[0]?.intent.title).toContain("明天");
      expect(submitted[0]?.fields.scheduledDate).toBeNull();
      expect(submitted[0]?.fields.priority).toBe("p1");
      expect(submitted[0]?.dismissedTokenIds).toHaveLength(1);
    } finally {
      await handle.unmount();
    }
  });

  test("IME composition Enter never submits, Shift+Enter toggles notes, Esc cancels", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const submitted: TaskComposerSubmitPayload[] = [];
    let cancelled = 0;
    const handle = await renderWithApp(
      <TaskComposer
        onCancel={() => {
          cancelled += 1;
        }}
        onSubmit={(payload) => {
          submitted.push(payload);
        }}
        referenceDate="2026-12-12"
        variant="inline"
      />,
      { container: harness.container },
    );
    try {
      const input = harness.container.querySelector<HTMLInputElement>("input");
      if (!input) throw new Error("Expected the composer title input");
      await typeInto(input, "评审产品方案 !p1");

      await act(async () => {
        dispatchKeydown(input, { key: "Enter", keyCode: 229, isComposing: true });
        dispatchKeydown(input, { key: "Enter", isComposing: true });
        await Promise.resolve();
      });
      expect(submitted).toHaveLength(0);

      await act(async () => {
        dispatchKeydown(input, { key: "Enter", keyCode: 13 });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(submitted).toHaveLength(1);
      expect(submitted[0]?.intent.title).toBe("评审产品方案");
      expect(submitted[0]?.fields.priority).toBe("p1");

      // Composer cleared itself, ready for rapid consecutive entry.
      expect(input.value).toBe("");

      await act(async () => {
        dispatchKeydown(input, { key: "Enter", keyCode: 13, isComposing: false });
        await Promise.resolve();
      });
      expect(submitted).toHaveLength(1);

      await typeInto(input, "Ship 45m");
      await act(async () => {
        dispatchKeydown(input, { key: "Enter", keyCode: 13, isComposing: false });
        await Promise.resolve();
      });
      expect(submitted).toHaveLength(2);

      const notesToggle = harness.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Add note (Shift+Enter)"]',
      );
      if (!notesToggle) throw new Error("Expected the notes toggle");
      await act(async () => {
        notesToggle.click();
        await Promise.resolve();
      });
      expect(harness.container.querySelector("textarea")).toBeNull();
      const notesComposer = harness.container.querySelector<HTMLElement>(
        '[data-testid="task-composer-notes"]',
      );
      expect(notesComposer).not.toBeNull();
      expect(notesComposer?.getAttribute("data-composer-preset")).toBe("composer");
      // Regression: opening notes must not stack a title `border-b` on top of notes `border-t`.
      const titleField = harness.container.querySelector('[data-slot="task-composer-title-field"]');
      expect(titleField?.className).not.toContain("border-b");
      const notesSurface = notesComposer?.querySelector<HTMLElement>(
        '[data-slot="inkade-rich-composer-surface"]',
      );
      expect(notesSurface?.getAttribute("data-composer-variant")).toBe("borderless");

      let pm: HTMLElement | null = null;
      for (let i = 0; i < 30; i += 1) {
        pm = notesComposer?.querySelector<HTMLElement>(".ProseMirror") ?? null;
        if (pm) break;
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
      }
      expect(pm).not.toBeNull();

      await act(async () => {
        dispatchKeydown(pm!, { key: "Enter", keyCode: 13 });
        await Promise.resolve();
      });
      expect(submitted).toHaveLength(2);

      await act(async () => {
        dispatchKeydown(input, { key: "Escape" });
        await Promise.resolve();
      });
      // First `Esc` collapses the open notes row; the second cancels the composer.
      expect(cancelled).toBe(0);
      expect(harness.container.querySelector('[data-testid="task-composer-notes"]')).toBeNull();
      await act(async () => {
        dispatchKeydown(input, { key: "Escape" });
        await Promise.resolve();
      });
      expect(cancelled).toBe(1);
    } finally {
      await handle.unmount();
    }
  });

  test("inline tier keeps the input, pill, and buttons on one height tier", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(
      <div>
        <TaskComposer
          contextDefaults={{ scheduledDate: "2026-12-12" }}
          onSubmit={() => undefined}
          referenceDate="2026-12-12"
          variant="inline"
        />
        <TaskComposer
          contextDefaults={{ scheduledDate: "2026-12-12" }}
          onSubmit={() => undefined}
          referenceDate="2026-12-12"
          size="xs"
          variant="inline"
        />
      </div>,
      { container: harness.container },
    );
    try {
      const forms = harness.container.querySelectorAll("form");
      expect(forms).toHaveLength(2);
      for (const [index, tier] of (["sm", "xs"] as const).entries()) {
        const form = forms[index]!;
        const titleField = form.querySelector('[data-slot="task-composer-title-field"]');
        const submit = form.querySelector('button[type="submit"]');
        const schedulePill = form.querySelector<HTMLButtonElement>('button[aria-label="Change task date"]');
        const notesToggle = form.querySelector<HTMLButtonElement>(
          'button[aria-label="Add note (Shift+Enter)"]',
        );
        const expandBtn = form.querySelector<HTMLButtonElement>(
          '[data-testid="task-composer-expand-btn"]',
        );
        if (!titleField || !submit || !schedulePill || !notesToggle || !expandBtn) {
          throw new Error(`Expected all ${tier} controls`);
        }
        const expectedIconSize = tier === "sm" ? "icon-sm" : "icon-xs";
        expect(titleField.getAttribute("data-size")).toBe(tier);
        expect(titleField.querySelector("input")?.className).toContain("bg-transparent");
        for (const control of [submit, schedulePill]) {
          expect(control.getAttribute("data-inkade-size")).toBe(tier);
        }
        expect(notesToggle.getAttribute("data-inkade-size")).toBe(expectedIconSize);
        expect(notesToggle.getAttribute("data-icon-only")).toBe("true");
        expect(expandBtn.getAttribute("data-inkade-size")).toBe(expectedIconSize);
        expect(expandBtn.getAttribute("data-icon-only")).toBe("true");
      }
    } finally {
      await handle.unmount();
    }
  });

  test("inline, popover, and modal variants render their form factor", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(
      <div>
        <TaskComposer onSubmit={() => undefined} referenceDate="2026-12-12" variant="inline" />
        <TaskComposer
          lockedTime={{ startMin: 840, durationMin: 90 }}
          onSubmit={() => undefined}
          referenceDate="2026-12-12"
          variant="popover"
        />
        <TaskComposer
          attachmentsSlot={<span data-testid="composer-attachments">files</span>}
          onSubmit={() => undefined}
          referenceDate="2026-12-12"
          variant="modal"
        >
          <span data-testid="composer-extra-field">priority</span>
        </TaskComposer>
      </div>,
      { container: harness.container },
    );
    try {
      const forms = harness.container.querySelectorAll("form");
      expect(forms).toHaveLength(3);
      expect(harness.container.textContent).toContain("14:00 – 15:30 · 1.5h");
      expect(harness.container.querySelector('[data-testid="composer-attachments"]')).not.toBeNull();
      expect(harness.container.querySelector('[data-testid="composer-extra-field"]')).not.toBeNull();
      // Popover exposes cancel and restores on-demand notes toggle; inline stays a single-line quick-add row.
      expect(
        forms[1]!.querySelector('button[aria-label="Add note (Shift+Enter)"]'),
      ).not.toBeNull();
      expect(forms[2]!.querySelectorAll('button[type="button"]').length).toBeGreaterThan(0);
      expect(forms[0]!.querySelector('[data-testid="task-composer-expand-btn"]')).not.toBeNull();
      expect(forms[1]!.querySelector('[data-testid="task-composer-expand-btn"]')).not.toBeNull();
      expect(forms[2]!.querySelector('[data-testid="task-composer-expand-btn"]')).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  test("expand button forwards title, rich markdown notes, parsed fields, and context to QuickCapture", async () => {
    const { asProjectId, asSpaceId } = await import("@inkade/core");
    const { useWorkspaceShellStore } = await import("../../shell/workspace-shell-store.ts");
    useWorkspaceShellStore.getState().setQuickCaptureOpen(false);
    harness = installWebDomHarness({ locale: "en-US" });
    const expanded: Array<{
      readonly rawText: string;
      readonly descriptionMarkdown: string;
      readonly prefill: import("../../../components/quick-capture/quick-capture-types.ts").QuickCapturePrefill;
    }> = [];
    const spaceId = asSpaceId("spc_exp_1");
    const projectId = asProjectId("prj_exp_1");

    const handle = await renderWithApp(
      <div>
        <TaskComposer
          contextDefaults={{ spaceId, projectId, scheduledDate: null }}
          expandTestId="expand-custom"
          onExpandToQuickCapture={(payload) => {
            expanded.push({
              rawText: payload.rawText,
              descriptionMarkdown: payload.descriptionMarkdown,
              prefill: payload.prefill,
            });
          }}
          onSubmit={() => undefined}
          referenceDate="2026-12-12"
          variant="inline"
        />
        <TaskComposer
          contextDefaults={{ spaceId, scheduledDate: null }}
          expandTestId="expand-default"
          onSubmit={() => undefined}
          referenceDate="2026-12-12"
          variant="inline"
        />
      </div>,
      { container: harness.container },
    );
    try {
      const inputs = harness.container.querySelectorAll<HTMLInputElement>("input");
      await typeInto(inputs[0]!, "Draft spec !p1 #docs");

      const notesToggle = harness.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Add note (Shift+Enter)"]',
      )!;
      await act(async () => {
        notesToggle.click();
        await Promise.resolve();
      });
      let pm: HTMLElement | null = null;
      for (let i = 0; i < 30; i += 1) {
        pm = harness.container.querySelector<HTMLElement>('[data-testid="task-composer-notes"] .ProseMirror');
        if (pm) break;
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
      }
      expect(pm).not.toBeNull();
      await act(async () => {
        const pasteEvent = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
        Object.defineProperty(pasteEvent, "clipboardData", {
          configurable: true,
          value: {
            files: [],
            getData: (type: string) => (type === "text/plain" ? "- Rich bullet note" : ""),
          },
        });
        pm!.dispatchEvent(pasteEvent);
        await Promise.resolve();
      });

      const customExpandBtn = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="expand-custom"]',
      )!;
      await act(async () => {
        customExpandBtn.click();
        await Promise.resolve();
      });
      expect(expanded).toHaveLength(1);
      expect(expanded[0]?.rawText).toBe("Draft spec !p1 #docs");
      expect(expanded[0]?.descriptionMarkdown).toContain("Rich bullet note");
      expect(expanded[0]?.prefill).toMatchObject({
        intent: "task",
        destination: "space",
        spaceId,
        projectId,
        priority: "p1",
        unscheduled: true,
        title: "Draft spec !p1 #docs",
      });
      expect(expanded[0]?.prefill.text).toContain("Rich bullet note");
      expect(inputs[0]!.value).toBe("");

      // Fallback handler opens global QuickCapture directly when no custom callback is passed.
      await typeInto(inputs[1]!, "Backlog item !p2");
      await act(async () => {
        harness!.container.querySelector<HTMLButtonElement>('[data-testid="expand-default"]')!.click();
        await Promise.resolve();
      });
      const shell = useWorkspaceShellStore.getState();
      expect(shell.quickCaptureOpen).toBe(true);
      expect(shell.quickCapturePrefill).toMatchObject({
        intent: "task",
        destination: "space",
        spaceId,
        priority: "p2",
        unscheduled: true,
        title: "Backlog item !p2",
      });
      shell.setQuickCaptureOpen(false);
    } finally {
      useWorkspaceShellStore.getState().setQuickCaptureOpen(false);
      await handle.unmount();
    }
  });

  test("token chips render every parsed kind with dismiss affordances", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dismissed: string[] = [];
    const handle = await renderWithApp(
      <TaskComposerTokenChips
        onDismiss={(tokenId) => dismissed.push(tokenId)}
        tokens={[
          { id: "priority:0:3", kind: "priority", raw: "!p1", start: 0, end: 3, value: "p1" },
          { id: "scheduledDate:4:10", kind: "scheduledDate", raw: "明天", start: 4, end: 6, value: "2026-12-13" },
          { id: "scheduledSlot:7:9", kind: "scheduledSlot", raw: "下午", start: 7, end: 9, value: "afternoon" },
          { id: "scheduledStartMin:10:15", kind: "scheduledStartMin", raw: "14:00", start: 10, end: 15, value: 840 },
          { id: "durationMin:16:20", kind: "durationMin", raw: "45m", start: 16, end: 19, value: 45 },
          { id: "dueDate:20:30", kind: "dueDate", raw: "截止周五", start: 20, end: 24, value: "2026-12-18" },
          { id: "recurrenceRule:25:31", kind: "recurrenceRule", raw: "每周", start: 25, end: 27, value: "weekly" },
          { id: "tag:32:36", kind: "tag", raw: "#规划", start: 32, end: 35, value: "规划" },
        ]}
      />,
      { container: harness.container },
    );
    try {
      const strip = harness.container.querySelector('[data-testid="quick-syntax-preview"]');
      if (!strip) throw new Error("Expected the chip strip");
      expect(strip.querySelectorAll("[data-token-kind]")).toHaveLength(8);
      expect(strip.textContent).toContain("P1");
      expect(strip.textContent).toContain("2026-12-13");
      expect(strip.textContent).toContain("45m");
      expect(strip.textContent).toContain("规划");
      const dismissButtons = strip.querySelectorAll("button");
      expect(dismissButtons).toHaveLength(8);
      await act(async () => {
        dismissButtons[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });
      expect(dismissed).toEqual(["priority:0:3"]);
    } finally {
      await handle.unmount();
    }
  });

  test("ignores onBlur into portaled Inkade overlays (Select/Menu) and only calls onEmptyOutsideBlur on genuine outside blur", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let blurredOutside = 0;
    const handle = await renderWithApp(
      <div>
        <TaskComposer
          contextDefaults={{ scheduledDate: "2026-12-12" }}
          formTestId="inline-blur-form"
          onEmptyOutsideBlur={() => {
            blurredOutside += 1;
          }}
          onSubmit={() => undefined}
          referenceDate="2026-12-12"
          variant="inline"
        />
        <button data-testid="outside-plain-target" type="button">
          Outside
        </button>
      </div>,
      { container: harness.container },
    );
    try {
      const form = harness.container.querySelector<HTMLFormElement>('[data-testid="inline-blur-form"]')!;
      const scheduleTrigger = form.querySelector<HTMLButtonElement>('button[aria-label="Change task date"]')!;
      await act(async () => {
        scheduleTrigger.click();
        await Promise.resolve();
      });
      const schedulePopup = harness.document.body.querySelector<HTMLElement>(
        '[data-inkade-slot="popover-popup"]',
      );
      expect(schedulePopup).not.toBeNull();
      const firstOption = schedulePopup!.querySelector<HTMLElement>(
        '[data-slot="select-popover-option"]',
      )!;
      expect(firstOption).not.toBeNull();
      expect(form.contains(firstOption)).toBe(false);

      const input = form.querySelector<HTMLInputElement>("input")!;
      await act(async () => {
        input.dispatchEvent(
          new harness!.window.FocusEvent("focusout", {
            bubbles: true,
            relatedTarget: firstOption,
          }),
        );
        await Promise.resolve();
      });
      expect(blurredOutside).toBe(0);

      const outsideBtn = harness.container.querySelector<HTMLButtonElement>('[data-testid="outside-plain-target"]')!;
      await act(async () => {
        input.dispatchEvent(
          new harness!.window.FocusEvent("focusout", {
            bubbles: true,
            relatedTarget: outsideBtn,
          }),
        );
        await Promise.resolve();
      });
      expect(blurredOutside).toBe(1);
    } finally {
      await handle.unmount();
    }
  });
});

import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import {
  createRoot,
  installWebDomHarness,
  type WebDomHarness,
} from "../../../test-utils/dom-harness.ts";
import { TaskCardTitle } from "./TaskCardTitle.tsx";

const TASK_TITLE = "晚间代码评审-e2e-tasks-abc123";

function renderTaskCardTitle(
  container: HTMLElement,
  props: {
    readonly taskKey: string | null;
    readonly showTaskKey?: boolean | undefined;
    readonly markdownTitle?: string;
  },
): void {
  const root = createRoot(container);
  act(() => {
    root.render(
      <TaskCardTitle
        cleanMarkdownTitle={props.markdownTitle ?? TASK_TITLE}
        cleanTitle={TASK_TITLE}
        descriptionMarkdown={null}
        isCompleted={false}
        showTaskKey={props.showTaskKey}
        taskKey={props.taskKey}
      />,
    );
  });
}

describe("TaskCardTitle task key / title semantic separation", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("hides task key by default and renders it separately when showTaskKey is explicitly enabled", () => {
    harness = installWebDomHarness({ locale: "zh-CN" });
    renderTaskCardTitle(harness.container, { taskKey: "KRN-7" });
    expect(harness.container.querySelector('[data-testid="task-card-key"]')).toBeNull();

    renderTaskCardTitle(harness.container, { taskKey: "KRN-7", showTaskKey: true });

    const keyElement = harness.container.querySelector<HTMLElement>(
      '[data-testid="task-card-key"]',
    );
    const titleElement = harness.container.querySelector<HTMLElement>(
      '[data-testid="task-card-title-text"]',
    );
    const titleParagraph = harness.container.querySelector<HTMLElement>("p");

    expect(keyElement).not.toBeNull();
    expect(titleElement).not.toBeNull();
    expect(keyElement).not.toBe(titleElement);
    expect(keyElement?.textContent).toBe("KRN-7");
    expect(titleElement?.textContent).toBe(TASK_TITLE);
    // The card title stays one readable sentence for assistive tech and inline selection.
    expect(titleParagraph?.textContent).toBe(`KRN-7 ${TASK_TITLE}`);
  });

  it("renders the exact title without a key element for an unkeyed (optimistic) task", () => {
    harness = installWebDomHarness({ locale: "zh-CN" });
    renderTaskCardTitle(harness.container, { taskKey: null });

    const titleElement = harness.container.querySelector<HTMLElement>(
      '[data-testid="task-card-title-text"]',
    );
    const titleParagraph = harness.container.querySelector<HTMLElement>("p");

    expect(harness.container.querySelector('[data-testid="task-card-key"]')).toBeNull();
    expect(titleElement?.textContent).toBe(TASK_TITLE);
    expect(titleParagraph?.textContent).toBe(TASK_TITLE);
  });

  it("keeps the title element exact so a similar-prefix distractor title cannot satisfy it", () => {
    harness = installWebDomHarness({ locale: "zh-CN" });
    renderTaskCardTitle(harness.container, {
      taskKey: "KRN-8",
      markdownTitle: `${TASK_TITLE}-旧任务`,
    });

    const titleElement = harness.container.querySelector<HTMLElement>(
      '[data-testid="task-card-title-text"]',
    );

    expect(titleElement?.textContent).toBe(`${TASK_TITLE}-旧任务`);
    expect(titleElement?.textContent).not.toBe(TASK_TITLE);
    expect(titleElement?.textContent?.startsWith(TASK_TITLE)).toBe(true);
  });
});

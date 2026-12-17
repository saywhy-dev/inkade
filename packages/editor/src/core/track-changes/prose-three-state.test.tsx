import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { enUS, InkadeI18nProvider } from "@inkade/i18n";
import {
  buildInlineReviewModel,
  reconstructMarkdownFromSuggestions,
} from "@inkade/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { InlineTrackChangesViewer } from "../../index.ts";
import {
  flushEditorTasks,
  installEditorDomEnv,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";

function findButtonByText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
    btn.textContent?.includes(text),
  );
}

const OLD_MD = ["# Title", "", "Keep this sentence.", "", "Old decision text."].join("\n");
const NEW_MD = ["# Title", "", "Keep this sentence.", "", "New decision text."].join("\n");

describe("Prose-first three-state review", () => {
  let domEnv: EditorDomEnv | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
  });

  afterEach(async () => {
    if (root) {
      const current = root;
      root = null;
      await act(async () => {
        current.unmount();
        await Promise.resolve();
      });
    }
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  it("switches annotated → clean → source while preserving hunk decisions", async () => {
    const applied: string[] = [];
    root = createRoot(domEnv!.container);
    await act(async () => {
      root!.render(
        <InkadeI18nProvider locale="en-US">
          <InlineTrackChangesViewer
            newMarkdown={NEW_MD}
            oldMarkdown={OLD_MD}
            onApplyResolvedMarkdown={(md) => applied.push(md)}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const viewer = domEnv!.container.querySelector<HTMLElement>('[data-slot="inline-track-changes-viewer"]');
    expect(viewer?.dataset.viewMode).toBe("annotated");

    const hunkCard = domEnv!.container.querySelector<HTMLElement>("[data-hunk-id]");
    expect(hunkCard).not.toBeNull();
    // Prose-first annotated mode keeps semantic ins/del wrappers for accessibility and review tests.
    expect(hunkCard!.querySelector("ins.inkade-suggestion-ins")).not.toBeNull();
    expect(hunkCard!.querySelector("del.inkade-suggestion-del")).not.toBeNull();

    // Accept the first hunk, then switch modes — decision must survive.
    await act(async () => {
      findButtonByText(hunkCard!, enUS.reader.acceptHunk)?.click();
      await Promise.resolve();
    });
    expect(hunkCard?.dataset.hunkDecision).toBe("accepted");

    await act(async () => {
      findButtonByText(domEnv!.container, enUS.reader.reviewModeClean)?.click();
      await Promise.resolve();
    });
    expect(viewer?.dataset.viewMode).toBe("clean");
    expect(domEnv!.container.querySelector('[data-slot="review-clean-draft"]')).not.toBeNull();
    expect(domEnv!.container.querySelector('[data-hunk-id]')).not.toBeNull();

    await act(async () => {
      findButtonByText(domEnv!.container, enUS.reader.reviewModeSource)?.click();
      await Promise.resolve();
    });
    expect(viewer?.dataset.viewMode).toBe("source");
    expect(domEnv!.container.querySelector('[data-slot="review-source-diff"]')).not.toBeNull();
    expect(domEnv!.container.querySelector('[data-hunk-id]')).not.toBeNull();

    await act(async () => {
      findButtonByText(domEnv!.container, enUS.reader.reviewModeAnnotated)?.click();
      await Promise.resolve();
    });
    expect(viewer?.dataset.viewMode).toBe("annotated");
    expect(domEnv!.container.querySelector<HTMLElement>("[data-hunk-id]")?.dataset.hunkDecision).toBe("accepted");

    // Cherry-pick apply reconstructs from the accepted decision (real write-back payload).
    await act(async () => {
      findButtonByText(domEnv!.container, enUS.reader.applyResolved)?.click();
      await Promise.resolve();
    });
    expect(applied).toHaveLength(1);
    expect(applied[0]).toContain("New decision text.");
  });

  it("collapses deletions into a capsule and expands all with one click", async () => {
    root = createRoot(domEnv!.container);
    await act(async () => {
      root!.render(
        <InkadeI18nProvider locale="en-US">
          <InlineTrackChangesViewer newMarkdown={NEW_MD} oldMarkdown={OLD_MD} />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const collapsed = domEnv!.container.querySelector<HTMLElement>('[data-hunk-deleted="collapsed"]');
    expect(collapsed).not.toBeNull();
    expect(collapsed?.textContent).toContain("Old decision text.");

    await act(async () => {
      findButtonByText(domEnv!.container, enUS.reader.expandDeletedText)?.click();
      await Promise.resolve();
    });
    const expanded = domEnv!.container.querySelector<HTMLElement>('[data-hunk-deleted="expanded"]');
    expect(expanded).not.toBeNull();
    expect(expanded?.querySelector('[data-hunk-deleted-body]')).not.toBeNull();

    await act(async () => {
      findButtonByText(domEnv!.container, enUS.reader.collapseDeletedText)?.click();
      await Promise.resolve();
    });
    expect(domEnv!.container.querySelector('[data-hunk-deleted="collapsed"]')).not.toBeNull();
  });

  it("blocks Apply until all pending hunks are resolved", async () => {
    const applied: string[] = [];
    root = createRoot(domEnv!.container);
    await act(async () => {
      root!.render(
        <InkadeI18nProvider locale="en-US">
          <InlineTrackChangesViewer
            newMarkdown={NEW_MD}
            oldMarkdown={OLD_MD}
            onApplyResolvedMarkdown={(md) => applied.push(md)}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const applyButton = findButtonByText(domEnv!.container, enUS.reader.applyResolved);
    expect(applyButton).toBeDefined();
    expect(applyButton?.disabled).toBe(true);

    await act(async () => {
      applyButton?.click();
      await Promise.resolve();
    });
    expect(applied).toHaveLength(0);

    await act(async () => {
      findButtonByText(domEnv!.container, enUS.reader.acceptAll)?.click();
      await Promise.resolve();
    });
    expect(applyButton?.disabled).toBe(false);

    await act(async () => {
      applyButton?.click();
      await Promise.resolve();
    });
    expect(applied).toHaveLength(1);
  });
});

describe("cherry-pick reconstruction write-back payload", () => {
  it("reconstructs selective accept/reject into the exact target Markdown", () => {
    const model = buildInlineReviewModel(OLD_MD, NEW_MD);
    expect(model.hunks.length).toBeGreaterThan(0);
    const decisions = Object.fromEntries(
      model.hunks.map((hunk) => [hunk.id, hunk.index === 0 ? "accepted" : "rejected"]),
    ) as Record<string, "accepted" | "rejected">;
    const resolved = reconstructMarkdownFromSuggestions(model.segments, decisions);
    expect(resolved).toContain("New decision text.");
    expect(resolved).not.toContain("Old decision text.");
  });
});

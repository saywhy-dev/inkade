import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, type AskCitation } from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { INITIAL_ASK_STREAM_STATE, type AskStreamState } from "./useAskStream.ts";
import { AskResultsPane } from "./AskResultsPane.tsx";

const CITATION: AskCitation = {
  kind: "text",
  index: 1,
  target: { entityType: "document", entityId: asDocumentId("doc_ask") },
  spaceId: asSpaceId("spc_ask"),
  trustTier: "owner_authored",
  headingPath: "Heading",
  nodeId: null,
  title: "Ask Document",
  docKind: "article",
  excerpt: "Excerpt",
  score: 0.9,
};

function baseState(overrides: Partial<AskStreamState> = {}): AskStreamState {
  return {
    ...INITIAL_ASK_STREAM_STATE,
    submittedQuestion: "What is Inkade?",
    answerText: "Inkade is a knowledge hub.",
    phase: "done",
    citations: [CITATION],
    provider: "local",
    model: "tiny",
    ...overrides,
  } as AskStreamState;
}

function click(element: Element | null | undefined): void {
  if (!element) throw new Error("expected clickable element");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("AskResultsPane", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("renders empty suggestions and picks one", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const picked: string[] = [];
    const handle = await renderWithApp(
      <AskResultsPane
        citedCardItems={[]}
        hasSpaces
        markdownExport=""
        onClear={() => {}}
        onConfigureAi={() => {}}
        onOpenCitation={() => {}}
        onPickSuggestion={(item) => picked.push(item)}
        onSaveAsArticle={() => {}}
        onSendToAde={() => {}}
        savePending={false}
        sendAdePending={false}
        streamState={INITIAL_ASK_STREAM_STATE}
        suggestions={["Summarize", "Compare"]}
      />,
      { container: harness.container },
    );
    try {
      const suggestion = [...harness.container.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Summarize",
      );
      click(suggestion);
      expect(picked).toEqual(["Summarize"]);
    } finally {
      await handle.unmount();
    }
  });

  it("renders streaming, fallback, citations, actions and error states", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const calls: string[] = [];
    const handle = await renderWithApp(
      <div>
        <AskResultsPane
          citedCardItems={[]}
          hasSpaces={false}
          markdownExport="## Answer"
          onClear={() => calls.push("clear")}
          onConfigureAi={() => calls.push("configure")}
          onOpenCitation={() => calls.push("citation")}
          onPickSuggestion={() => {}}
          onSaveAsArticle={() => calls.push("save")}
          onSendToAde={() => calls.push("ade")}
          savePending
          sendAdePending
          streamState={baseState({ fallbackMode: true, phase: "streaming" })}
          suggestions={[]}
        />
        <AskResultsPane
          citedCardItems={[]}
          hasSpaces
          markdownExport=""
          onClear={() => calls.push("clear")}
          onConfigureAi={() => calls.push("configure")}
          onOpenCitation={() => calls.push("citation")}
          onPickSuggestion={() => {}}
          onSaveAsArticle={() => calls.push("save")}
          onSendToAde={() => calls.push("ade")}
          savePending={false}
          sendAdePending={false}
          streamState={baseState({ phase: "error", error: "boom" })}
          suggestions={[]}
        />
      </div>,
      { container: harness.container },
    );
    try {
      expect(harness.container.querySelector('[role="alert"]')?.textContent).toContain("boom");
      const save = [...harness.container.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Save as Article",
      );
      click(save);
      expect(calls).toContain("save");
      const clear = [...harness.container.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Reset",
      );
      click(clear);
      expect(calls).toContain("clear");
      const configure = [...harness.container.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.includes("Configure"),
      );
      click(configure);
      expect(calls).toContain("configure");
    } finally {
      await handle.unmount();
    }
  });
});

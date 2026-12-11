import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asEntityCommentId, asSpaceId, asTaskId, type AskCitation } from "@inkade/core";
import {
  askStreamReducer,
  INITIAL_ASK_STREAM_STATE,
  useAskStream,
} from "./useAskStream.ts";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { act, createElement } from "react";

function makeCitation(index: number): AskCitation {
  return {
    kind: "text",
    index,
    target: { entityType: "document", entityId: asDocumentId(`doc_${index}`) },
    title: `Doc ${index}`,
    docKind: "article",
    spaceId: asSpaceId("spc_1"),
    trustTier: "owner_authored",
    headingPath: "Overview",
    nodeId: null,
    excerpt: "Excerpt text",
    score: 0.9,
  };
}

function makeRecordCitation(index: number): AskCitation {
  return {
    kind: "record",
    index,
    target: { entityType: "task", entityId: asTaskId(`tsk_${index}`) },
    title: `Task ${index}`,
    spaceId: asSpaceId("spc_1"),
    trustTier: "owner_authored",
    fieldKeys: ["statusId", "priority", "dueDate"],
    summary: "Priority p1 · due tomorrow",
    score: 0.88,
    hop: 1,
  };
}

describe("useAskStream askStreamReducer", () => {
  it("transitions idle -> streaming -> meta -> delta -> complete -> done", () => {
    const started = askStreamReducer(INITIAL_ASK_STREAM_STATE, {
      type: "start",
      question: "What changed?",
    });
    expect(started.phase).toBe("streaming");
    expect(started.submittedQuestion).toBe("What changed?");
    expect(started.error).toBeNull();

    const withMeta = askStreamReducer(started, {
      type: "meta",
      citations: [makeCitation(1)],
      fallbackMode: false,
      provider: "openai",
      model: "gpt-4o-mini",
    });
    expect(withMeta.phase).toBe("streaming");
    expect(withMeta.citations).toHaveLength(1);
    expect(withMeta.provider).toBe("openai");

    const withDelta = askStreamReducer(withMeta, {
      type: "delta",
      answerText: "Partial answer",
    });
    expect(withDelta.phase).toBe("streaming");
    expect(withDelta.answerText).toBe("Partial answer");

    const done = askStreamReducer(withDelta, {
      type: "complete",
      fullText: "Full cited answer [1] [2].",
      citations: [makeCitation(1), makeRecordCitation(2)],
      fallbackMode: false,
      provider: "openai",
      model: "gpt-4o-mini",
    });
    expect(done.phase).toBe("done");
    expect(done.answerText).toBe("Full cited answer [1] [2].");
    expect(done.citations).toHaveLength(2);
    expect(done.citations[0]?.kind).toBe("text");
    expect(done.citations[1]?.kind).toBe("record");
    expect(done.error).toBeNull();
  });

  it("transitions streaming -> error on failure and preserves partial context", () => {
    const started = askStreamReducer(INITIAL_ASK_STREAM_STATE, {
      type: "start",
      question: "Summarize docs",
    });
    const partial = askStreamReducer(started, {
      type: "delta",
      answerText: "Halfway...",
    });
    const failed = askStreamReducer(partial, {
      type: "fail",
      error: "Gateway timeout",
    });
    expect(failed.phase).toBe("error");
    expect(failed.error).toBe("Gateway timeout");
    expect(failed.answerText).toBe("Halfway...");
    expect(failed.submittedQuestion).toBe("Summarize docs");
  });

  it("handles stop during streaming and resets cleanly on clear", () => {
    const started = askStreamReducer(INITIAL_ASK_STREAM_STATE, {
      type: "start",
      question: "Stop me",
    });
    const delta = askStreamReducer(started, { type: "delta", answerText: "Chunk 1" });
    const stopped = askStreamReducer(delta, { type: "stop" });
    expect(stopped.phase).toBe("done");
    expect(stopped.answerText).toBe("Chunk 1");

    const cleared = askStreamReducer(stopped, { type: "clear" });
    expect(cleared).toEqual(INITIAL_ASK_STREAM_STATE);
  });

  it("ignores stale streaming actions when idle or errored", () => {
    expect(
      askStreamReducer(INITIAL_ASK_STREAM_STATE, { type: "delta", answerText: "stale" }),
    ).toBe(INITIAL_ASK_STREAM_STATE);

    const errored = askStreamReducer(
      askStreamReducer(INITIAL_ASK_STREAM_STATE, { type: "start", question: "q" }),
      { type: "fail", error: "boom" },
    );
    expect(
      askStreamReducer(errored, {
        type: "meta",
        citations: [makeCitation(2)],
        fallbackMode: true,
        provider: "local",
        model: "none",
      }),
    ).toBe(errored);
  });
});

describe("useAskStream.runAsk", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("returns false on provider failure so the caller keeps the composer prompt", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const client = createTestInkadeClient();
    client.ai.askStream = () => Promise.reject(new Error("provider 500"));

    const resolved: { value: boolean | null } = { value: null };
    function AskProbe() {
      const { runAsk } = useAskStream("en-US");
      return createElement(
        "button",
        {
          "data-testid": "ask-run",
          onClick: () => {
            void runAsk("provider question", {
              contextMode: "all",
              selectedSpaceId: "",
              selectedViewId: "",
              selectedTag: "",
              selectedDocIds: [],
              searchMode: "hybrid",
            }).then((success) => {
              resolved.value = success;
            });
          },
          type: "button",
        },
        "run",
      );
    }

    const handle = await renderWithApp(createElement(AskProbe), {
      client,
      container: harness.container,
    });
    try {
      await act(async () => {
        (harness!.container.querySelector('[data-testid="ask-run"]') as HTMLButtonElement).click();
        await Promise.resolve();
      });
      await waitForCondition(() => resolved.value !== null, {
        label: "runAsk resolved after provider error",
      });
      expect(resolved.value).toBe(false);
    } finally {
      await handle.unmount();
    }
  });

  it("serializes polymorphic entities and commentIds under context.entities", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const capturedBodies: unknown[] = [];
    const client = createTestInkadeClient();
    client.ai.askStream = (input) => {
      capturedBodies.push(input);
      return Promise.resolve({
        fullText: "Done [1]",
        citations: [makeRecordCitation(1)],
        fallbackMode: false,
        provider: "openai",
        model: "gpt-4o-mini",
        retrievalCount: 1,
      });
    };

    const resolved: { value: boolean | null } = { value: null };
    function AskEntityProbe() {
      const { runAsk } = useAskStream("en-US");
      return createElement(
        "button",
        {
          "data-testid": "ask-entity-run",
          onClick: () => {
            void runAsk("inspect task and comment", {
              contextMode: "entities",
              selectedSpaceId: "",
              selectedViewId: "",
              selectedTag: "",
              selectedDocIds: [asDocumentId("doc_1")],
              selectedTaskIds: [asTaskId("tsk_1")],
              commentIds: [asEntityCommentId("cmt_1")],
              searchMode: "hybrid",
            }).then((success) => {
              resolved.value = success;
            });
          },
          type: "button",
        },
        "run",
      );
    }

    const handle = await renderWithApp(createElement(AskEntityProbe), {
      client,
      container: harness.container,
    });
    try {
      await act(async () => {
        (harness!.container.querySelector('[data-testid="ask-entity-run"]') as HTMLButtonElement).click();
        await Promise.resolve();
      });
      await waitForCondition(() => resolved.value === true, {
        label: "runAsk resolved with entities scope",
      });
      expect(capturedBodies[0]).toMatchObject({
        context: {
          mode: "entities",
          entities: [
            { entityType: "document", entityId: "doc_1" },
            { entityType: "task", entityId: "tsk_1" },
            { entityType: "entity_comment", entityId: "cmt_1" },
          ],
          documentIds: ["doc_1"],
        },
      });
    } finally {
      await handle.unmount();
    }
  });
});

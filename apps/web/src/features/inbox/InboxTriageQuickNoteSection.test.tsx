import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId, type DocumentSummary } from "@inkade/core";
import { InkadeI18nProvider } from "@inkade/i18n";
import { act } from "react";
import { createRoot, installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { InboxArchiveNoteDialog } from "./InboxArchiveNoteDialog.tsx";
import {
  InboxTriageQuickNoteSection,
  useInboxTriageNoteDraft,
} from "./InboxTriageQuickNoteSection.tsx";

const doc = {
  id: asDocumentId("doc_triage_note"),
  spaceId: asSpaceId("spc_inbox"),
  kind: "clip",
  title: "Triage doc",
  slug: "triage-doc",
  tags: [],
  pinned: false,
  archivedAt: null,
  trashedAt: null,
  unreadAgentUpdate: false,
  triage: { archived: false, snoozedUntil: null, markedUnread: false },
  excerpt: "",
  version: 1,
  createdAt: "2026-12-10T00:00:00.000Z",
  updatedAt: "2026-12-10T00:00:00.000Z",
} as never;

describe("useInboxTriageNoteDraft unmount flush", () => {
  let harness: WebDomHarness;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
  });

  afterEach(() => {
    harness.cleanup();
  });

  test("flushes the pending 500 ms note save when the pane unmounts without blur", async () => {
    const saved: Array<string | null> = [];
    let handle: ReturnType<typeof useInboxTriageNoteDraft> | null = null;

    function Probe(): null {
      handle = useInboxTriageNoteDraft(doc, "", (target, note) => {
        saved.push(note);
        void target;
        return Promise.resolve();
      });
      return null;
    }

    const container = harness.window.document.createElement("div");
    harness.window.document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <Probe />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    await act(async () => {
      handle!.handleChange("last few keystrokes");
      await Promise.resolve();
    });
    expect(saved).toEqual([]);

    await act(async () => {
      root.unmount();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(saved).toEqual(["last few keystrokes"]);
  });

  test("flushes pending draft against the original docId when prop switches without a key", async () => {
    const docB = {
      ...(doc as DocumentSummary),
      id: asDocumentId("doc_triage_note_b"),
      title: "Second triage doc",
      slug: "triage-doc-b",
    } as DocumentSummary;
    const savedCalls: Array<{ readonly id: string; readonly note: string | null }> = [];
    let handle: ReturnType<typeof useInboxTriageNoteDraft> | null = null;

    function Probe({ targetDoc }: { readonly targetDoc: DocumentSummary }): null {
      handle = useInboxTriageNoteDraft(targetDoc, "", (target, note) => {
        savedCalls.push({ id: target.id, note });
        return Promise.resolve();
      });
      return null;
    }

    const container = harness.window.document.createElement("div");
    harness.window.document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <Probe targetDoc={doc} />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    await act(async () => {
      handle!.handleChange("Draft strictly for docA");
      await Promise.resolve();
    });
    expect(savedCalls).toEqual([]);

    // Re-render without a React key so React reuses the component/hook instance across docs.
    await act(async () => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <Probe targetDoc={docB} />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(savedCalls).toEqual([
      { id: "doc_triage_note", note: "Draft strictly for docA" },
    ]);

    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });

  test("collapses empty triage notes by default and expands on click, while auto-opening existing notes", async () => {
    const container = harness.window.document.createElement("div");
    harness.window.document.body.appendChild(container);
    const root = createRoot(container);

    const noopSave = () => Promise.resolve();
    await act(async () => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <InboxTriageQuickNoteSection
            allDocs={[]}
            doc={doc}
            fullDoc={null}
            onSaveTriageNote={noopSave}
            pending={false}
            spaces={[]}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const expandBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="inbox-triage-note-expand"]',
    );
    expect(expandBtn).not.toBeNull();
    expect(expandBtn?.textContent).toContain("Add private triage note");
    expect(container.querySelector('[data-testid="inbox-triage-note-composer"]')).toBeNull();

    await act(async () => {
      expandBtn?.click();
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="inbox-triage-note-composer"]')).not.toBeNull();

    const docWithNote: DocumentSummary = {
      ...(doc as DocumentSummary),
      triage: { archived: false, snoozedUntil: null, markedUnread: false, noteMarkdown: "Keep for sprint" },
    };
    await act(async () => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <InboxTriageQuickNoteSection
            allDocs={[]}
            doc={docWithNote}
            fullDoc={null}
            key="doc_with_note"
            onSaveTriageNote={noopSave}
            pending={false}
            spaces={[]}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="inbox-triage-note-expand"]')).toBeNull();
    expect(container.querySelector('[data-testid="inbox-triage-note-composer"]')).not.toBeNull();

    // Clear button clears noteMarkdown to null without touching document content
    const clearedNotes: Array<string | null> = [];
    await act(async () => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <InboxTriageQuickNoteSection
            allDocs={[]}
            doc={docWithNote}
            fullDoc={null}
            key="doc_with_note_clear"
            onSaveTriageNote={(_target, note) => {
              clearedNotes.push(note);
              return Promise.resolve();
            }}
            pending={false}
            spaces={[]}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });
    const clearBtn = container.querySelector<HTMLButtonElement>('[data-testid="inbox-triage-note-clear"]');
    expect(clearBtn).not.toBeNull();
    await act(async () => {
      clearBtn?.click();
      await Promise.resolve();
    });
    expect(clearedNotes).toEqual([null]);

    await act(() => {
      root.unmount();
      return Promise.resolve();
    });
  });

  test("post-archive note dialog saves optional noteMarkdown and preserves draft on failure without repeating archive", async () => {
    const container = harness.window.document.createElement("div");
    harness.window.document.body.appendChild(container);
    const root = createRoot(container);

    let closedCount = 0;
    const saveAttempts: Array<string | null> = [];
    let shouldFail = true;

    await act(async () => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <InboxArchiveNoteDialog
            doc={doc}
            onClose={() => {
              closedCount += 1;
            }}
            onSave={(_target, note) => {
              saveAttempts.push(note);
              if (shouldFail) return Promise.reject(new Error("network timeout"));
              return Promise.resolve();
            }}
            pending={false}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const textarea = harness.window.document.querySelector<HTMLTextAreaElement>(
      '[data-testid="inbox-archive-note-input"]',
    )!;
    const saveBtn = harness.window.document.querySelector<HTMLButtonElement>(
      '[data-testid="inbox-archive-note-save"]',
    )!;
    expect(textarea).not.toBeNull();

    await act(async () => {
      Object.getOwnPropertyDescriptor(
        harness.window.HTMLTextAreaElement.prototype,
        "value",
      )?.set?.call(textarea, "Keep as architecture reference");
      textarea.dispatchEvent(new harness.window.Event("input", { bubbles: true }));
      await Promise.resolve();
    });

    // Failure keeps dialog open and preserves user draft
    await act(async () => {
      saveBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(saveAttempts).toEqual(["Keep as architecture reference"]);
    expect(closedCount).toBe(0);
    expect(textarea.value).toBe("Keep as architecture reference");

    // Retry succeeds and closes dialog
    shouldFail = false;
    await act(async () => {
      saveBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(saveAttempts).toEqual([
      "Keep as architecture reference",
      "Keep as architecture reference",
    ]);
    expect(closedCount).toBe(1);

    await act(() => {
      root.unmount();
      return Promise.resolve();
    });
  });
});

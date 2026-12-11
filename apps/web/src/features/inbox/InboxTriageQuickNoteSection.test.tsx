import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId, type DocumentSummary } from "@inkade/core";
import { InkadeI18nProvider } from "@inkade/i18n";
import { act } from "react";
import { createRoot, installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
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
    await act(() => {
      root.unmount();
      return Promise.resolve();
    });
  });
});

import "../../test-utils/bootstrap-dom.ts";
import { describe, expect, it } from "bun:test";
import { asDocumentId } from "@inkade/core";
import { InkadeI18nProvider } from "@inkade/i18n";
import { renderToStaticMarkup } from "react-dom/server";
import { makeTestDoc, makeTestSpace } from "../../test-utils/factories.ts";
import { DocumentHeaderTitle } from "./DocumentHeaderTitle.tsx";

const DOCUMENT_ID = asDocumentId("doc_p2_20_red");

function makeHeaderSave(overrides: Record<string, unknown> = {}) {
  return {
    autosaveStatus: "saved",
    hasConflict: true,
    isDirty: false,
    onOpenConflict: () => {},
    pending: false,
    syncBacklinks: true,
    syncStatus: "conflict",
    ...overrides,
  } as never;
}

function renderHeader(save: never): string {
  const doc = makeTestDoc({ id: DOCUMENT_ID, title: "P2-20 Conflict Document" });
  const space = makeTestSpace({ id: doc.spaceId });
  return renderToStaticMarkup(
    <InkadeI18nProvider locale="en-US">
      <DocumentHeaderTitle
        doc={doc}
        navActions={{
          onBackToList: () => {},
          onNavigateDocument: () => {},
          onNavigateBack: () => {},
          onNavigateSpace: () => {},
          onOpenMobileToc: () => {},
          onToggleListPane: () => {},
        }}
        save={save}
        space={{ activeSpaces: [space], current: space, name: space.name, schemaFields: [], workspaceDocs: [] }}
        view={{
          annotationsCount: 0,
          editing: true,
          editorMode: "rich",
          embeddedInList: false,
          hideHeaderActions: false,
          isLgUp: true,
          isReadOnly: false,
          listPaneHidden: false,
          shareViewerContext: false,
          showAgentDiff: false,
          showFormatBar: false,
          splitMode: "closed",
          tocCount: 0,
        }}
      />
    </InkadeI18nProvider>,
  );
}

describe("P2-20 document header sync status", () => {
  it("renders conflict precedence instead of green autosaved when the current document has a conflict", () => {
    const html = renderHeader(makeHeaderSave());

    expect(html).toContain('data-sync-status="conflict"');
    expect(html).not.toContain('data-sync-status="synced"');
    expect(html).toContain('data-testid="document-open-conflict"');
  });

  it("labels a remotely confirmed save as synced without a conflict action", () => {
    const html = renderHeader(
      makeHeaderSave({
        autosaveStatus: "saved",
        hasConflict: false,
        syncStatus: "synced",
      }),
    );

    expect(html).toContain('data-sync-status="synced"');
    expect(html).not.toContain('data-sync-status="conflict"');
    expect(html).not.toContain('data-testid="document-open-conflict"');
  });

  it("does not claim remote sync while the latest mutation is still queued", () => {
    const html = renderHeader(
      makeHeaderSave({
        autosaveStatus: "saved",
        hasConflict: false,
        syncStatus: "pending_sync",
      }),
    );

    expect(html).toContain('data-sync-status="pending_sync"');
    expect(html).not.toContain('data-sync-status="synced"');
  });

  it("hides header autosave status when local_only without pending edits", () => {
    const html = renderHeader(
      makeHeaderSave({
        autosaveStatus: "saved",
        hasConflict: false,
        isDirty: false,
        pending: false,
        syncStatus: "local_only",
      }),
    );

    expect(html).not.toContain('data-testid="document-autosave-status"');
    expect(html).not.toContain("data-sync-status=");
  });

  it("hides header autosave status when local_only with pending edits so SyncStatusPill stays the single offline surface", () => {
    const html = renderHeader(
      makeHeaderSave({
        autosaveStatus: "saving",
        hasConflict: false,
        isDirty: true,
        pending: true,
        syncStatus: "local_only",
      }),
    );

    expect(html).not.toContain('data-testid="document-autosave-status"');
    expect(html).not.toContain("data-sync-status=");
  });
});

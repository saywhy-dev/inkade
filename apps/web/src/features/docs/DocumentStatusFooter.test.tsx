import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId, type DocumentRecord } from "@inkade/core";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { DocumentStatusFooter } from "./DocumentStatusFooter.tsx";

const DOC: DocumentRecord = {
  id: asDocumentId("doc_footer_touch"),
  workspaceId: asWorkspaceId("ws_footer"),
  spaceId: asSpaceId("spc_footer"),
  kind: "article",
  title: "Touch target doc",
  slug: "touch-target-doc",
  dailyDate: null,
  contentMarkdown: "# body",
  contentText: "body",
  excerpt: "body",
  version: 4,
  trashedAt: null,
  properties: null,
  tags: [],
  pinned: false,
  unreadAgentUpdate: false,
  lastEditedByType: "human",
  updatedAt: "2026-12-09T10:00:00.000Z",
  createdAt: "2026-12-09T09:00:00.000Z",
};

/** Tokens the shared touch-expand CSS needs: an opt-in control plus gap-bounded padding. */
const TOUCH_EXPAND_TOKENS = ["[--inkade-touch-expand-block-pad:2px]", "[--inkade-touch-expand-inline-pad:2px]"];

describe("DocumentStatusFooter touch target", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("expands the 21px revisions button to a 24px+ hit box without overlapping neighbours", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    rendered = await renderWithApp(
      <DocumentStatusFooter
        doc={DOC}
        onOpenRevisions={() => undefined}
        readingStats={{ wordCount: 1, charCount: 4, minutes: 1 }}
        revisionCount={3}
        sepia={false}
      />,
    );

    const button = rendered.container.querySelector<HTMLButtonElement>(
      'button[title][data-touch-expand="true"]',
    );
    expect(button).not.toBeNull();
    const container = button?.parentElement;
    expect(container).not.toBeNull();
    for (const token of TOUCH_EXPAND_TOKENS) {
      expect(container?.className).toContain(token);
    }
    // The rendered box itself also reaches the 24px minimum on touch/mobile, so a direct size
    // probe (not only a hit-area probe) sees a compliant target.
    expect(button?.className).toContain("max-md:min-h-6");
    expect(button?.className).toContain("pointer-coarse:min-h-6");
  });
});

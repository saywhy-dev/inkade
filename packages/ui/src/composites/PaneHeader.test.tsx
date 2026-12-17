import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PaneHeader } from "./PaneHeader.tsx";

describe("PaneHeader", () => {
  it("locks a single 40px seam row with the canonical divider and probe attributes", () => {
    const html = renderToStaticMarkup(
      <PaneHeader aria-label="Inbox queue" role="banner" seamGroup="inbox">
        Queue
      </PaneHeader>,
    );
    expect(html).toContain('data-pane-header="true"');
    expect(html).toContain('data-pane-seam-group="inbox"');
    expect(html).toContain('role="banner"');
    expect(html).toContain('aria-label="Inbox queue"');
    expect(html).toContain("h-[var(--inkade-pane-header-h)]");
    expect(html).toContain("shrink-0");
    expect(html).toContain("box-border");
    expect(html).toContain("flex-nowrap");
    expect(html).toContain("border-b border-[var(--inkade-pane-divider)]");
    expect(html).toContain("px-[var(--inkade-pad-pane)]");
    expect(html).not.toContain("flex-wrap");
    expect(html).not.toContain("py-2");
    expect(html).toContain("flex h-full min-w-0 flex-1 items-stretch gap-1.5");
    expect(html).toContain("self-center");
    expect(html).not.toContain("flex shrink-0 items-center gap-1.5");
  });

  it("renders leading/children/actions/overflow slots in one non-wrapping row", () => {
    const html = renderToStaticMarkup(
      <PaneHeader
        actions={<button type="button">primary</button>}
        leading={<span>title</span>}
        overflow={<button type="button">more</button>}
        seamGroup="tasks-agenda"
      >
        summary
      </PaneHeader>,
    );
    expect(html).toContain("title");
    expect(html).toContain("summary");
    expect(html).toContain("primary");
    expect(html).toContain("more");
    expect(html).toContain('data-pane-seam-group="tasks-agenda"');
    expect(html).toContain("flex shrink-0 items-center gap-1.5");
    expect((html.match(/data-pane-header="true"/g) ?? []).length).toBe(1);
  });
});

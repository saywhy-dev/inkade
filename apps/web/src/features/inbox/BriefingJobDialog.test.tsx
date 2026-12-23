import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { act, useState } from "react";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { BriefingJobDialog } from "./BriefingJobDialog.tsx";
import { createEmptyBriefingDraft, type BriefingDraftState } from "./briefing-draft.ts";

describe("BriefingJobDialog custom cron safety", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("disables TimePicker and segmented frequencies for custom cron and only converts on explicit action", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let latestDraft: BriefingDraftState = {
      ...createEmptyBriefingDraft(null),
      cronExpr: "0 9 1 * *",
    };

    function Harness(): React.ReactElement {
      const [draft, setDraft] = useState<BriefingDraftState>(latestDraft);
      latestDraft = draft;
      return (
        <BriefingJobDialog
          activeBindings={[]}
          activeSpaces={[]}
          activeTokens={[]}
          contextPacks={[]}
          defaultArticleSpaceId={null}
          draft={draft}
          editingJobId={null}
          isAdmin={false}
          onOpenChange={() => {}}
          onSave={() => Promise.resolve()}
          open
          savingPending={false}
          setDraft={setDraft}
        />
      );
    }

    const handle = await renderWithApp(<Harness />, { container: harness.container });
    try {
      await waitForCondition(
        () => Boolean(harness!.document.body.querySelector('[data-testid="briefing-plain-schedule"]')),
        { label: "briefing plain schedule rendered" },
      );
      const timeTrigger = harness.document.body.querySelector<HTMLButtonElement>(
        '[data-testid="briefing-schedule-time"]',
      );
      expect(timeTrigger).not.toBeNull();
      expect(timeTrigger?.disabled).toBe(true);
      expect(harness.document.body.querySelector('[data-testid="briefing-freq-daily"]')?.hasAttribute("disabled")).toBe(true);
      expect(harness.document.body.textContent).toContain("09:00");
      expect(harness.document.body.textContent).not.toContain("07:30");

      const switchBtn = harness.document.body.querySelector<HTMLButtonElement>(
        '[data-testid="briefing-custom-to-simple"]',
      );
      expect(switchBtn).not.toBeNull();
      await act(async () => {
        switchBtn?.click();
        await Promise.resolve();
      });
      expect(latestDraft.cronExpr).toBe("0 9 * * *");
    } finally {
      await handle.unmount();
    }
  });

  it("does not fabricate 07:30 for unparseable custom cron", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const draft = {
      ...createEmptyBriefingDraft(null),
      cronExpr: "*/15 * * * *",
    };
    const handle = await renderWithApp(
      <BriefingJobDialog
        activeBindings={[]}
        activeSpaces={[]}
        activeTokens={[]}
        contextPacks={[]}
        defaultArticleSpaceId={null}
        draft={draft}
        editingJobId={null}
        isAdmin={false}
        onOpenChange={() => {}}
        onSave={() => Promise.resolve()}
        open
        savingPending={false}
        setDraft={() => undefined}
      />,
      { container: harness.container },
    );
    try {
      await waitForCondition(
        () => Boolean(harness!.document.body.querySelector('[data-testid="briefing-plain-schedule"]')),
        { label: "briefing custom schedule rendered" },
      );
      expect(harness.document.body.textContent).not.toContain("07:30");
      expect(harness.document.body.querySelector<HTMLButtonElement>('[data-testid="briefing-schedule-time"]')?.disabled).toBe(true);
    } finally {
      await handle.unmount();
    }
  });
});

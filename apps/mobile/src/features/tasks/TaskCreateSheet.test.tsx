import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asProjectId,
  asSpaceId,
  asWorkspaceId,
  todayLocalDateString,
  type ProjectRecord,
  type Space,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import React from "react";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
import type { TaskCreateSheetProps } from "./TaskCreateSheet.tsx";
import { computeTomorrowIsoDate } from "./task-helpers.ts";
import type { MobileTaskCreateInput } from "./task-quick-syntax.ts";

const FIXED_ISO = "2026-12-08T00:00:00.000Z";
const SAMPLE_TITLE = "评审方案 !p1 #规划 45m 明天 15:00";
const CREATE_LABEL = enUS.common.create;

const SPACE: Space = {
  id: asSpaceId("spc_main"),
  workspaceId: asWorkspaceId("ws_main"),
  parentId: null,
  slug: "main",
  name: "Main",
  sortOrder: 0,
  archivedAt: null,
  createdAt: FIXED_ISO,
  updatedAt: FIXED_ISO,
  icon: null,
  color: null,
  defaultKind: null,
  guidanceDocId: null,
};

const PROJECT: ProjectRecord = {
  id: asProjectId("prj_plan"),
  workspaceId: asWorkspaceId("ws_main"),
  spaceId: SPACE.id,
  slug: "plan",
  keyPrefix: "PLAN",
  name: "Plan",
  summary: "",
  icon: null,
  color: "#3b82f6",
  status: "planned",
  leadId: null,
  descriptionDocId: null,
  guidanceDocId: null,
  startDate: null,
  targetDate: null,
  properties: null,
  sortOrder: 0,
  version: 1,
  archivedAt: null,
  createdAt: FIXED_ISO,
  updatedAt: FIXED_ISO,
};

let activeScreen: RenderedMobileScreen | null = null;
let TaskCreateSheet: React.ComponentType<TaskCreateSheetProps>;

beforeAll(async () => {
  await ensureRnModuleMocks();
  TaskCreateSheet = (await import("./TaskCreateSheet.tsx")).TaskCreateSheet;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

async function renderCreateSheet(): Promise<{
  readonly screen: RenderedMobileScreen;
  readonly created: readonly MobileTaskCreateInput[];
}> {
  const created: MobileTaskCreateInput[] = [];
  const screen = await renderMobileScreen(
    <TaskCreateSheet
      visible
      spaces={[SPACE]}
      projects={[PROJECT]}
      defaultSpaceId={SPACE.id}
      isSubmitting={false}
      onClose={() => undefined}
      onCreate={(input) => {
        created.push(input);
        return Promise.resolve(true);
      }}
    />,
  );
  activeScreen = screen;
  await screen.waitFor(() => screen.queryByTestId("task-create-title-input"));
  return { screen, created };
}

function titleInput(screen: RenderedMobileScreen): HTMLInputElement {
  return screen.getByTestId("task-create-title-input") as HTMLInputElement;
}

function syntaxChips(screen: RenderedMobileScreen): readonly HTMLElement[] {
  return Array.from(
    screen.container.querySelectorAll<HTMLElement>('[data-testid^="task-create-syntax-chip-"]'),
  );
}

describe("Mobile TaskCreateSheet quick-syntax integration", () => {
  test("renders live chips and submits resolved structured fields with a clean title", async () => {
    const { screen, created } = await renderCreateSheet();
    await screen.changeText(titleInput(screen), SAMPLE_TITLE);

    await screen.waitFor(() => syntaxChips(screen).length === 5);
    expect(titleInput(screen).value).toBe(SAMPLE_TITLE);
    const chipTexts = syntaxChips(screen).map((chip) => chip.textContent ?? "");
    expect(chipTexts.some((text) => text.includes("P1"))).toBe(true);
    expect(chipTexts.some((text) => text.includes("#规划"))).toBe(true);
    expect(chipTexts.some((text) => text.includes("45m"))).toBe(true);
    expect(chipTexts.some((text) => text.includes("15:00"))).toBe(true);

    await screen.press(screen.getByText(CREATE_LABEL));

    expect(created).toHaveLength(1);
    const payload = created[0];
    expect(payload?.title).toBe("评审方案");
    expect(payload?.priority).toBe("p1");
    expect(payload?.tags).toEqual(["规划"]);
    expect(payload?.durationMin).toBe(45);
    expect(payload?.scheduledStartMin).toBe(15 * 60);
    expect(payload?.scheduledSlot).toBe("afternoon");
    expect(payload?.scheduledDate).toBe(computeTomorrowIsoDate(todayLocalDateString()));
    expect(payload?.projectId).toBeNull();
    expect(payload?.recurrenceRule).toBeNull();
  });

  test("dismissing the tag chip keeps #规划 in the title and drops it from tags", async () => {
    const { screen, created } = await renderCreateSheet();
    await screen.changeText(titleInput(screen), SAMPLE_TITLE);
    await screen.waitFor(() => syntaxChips(screen).length === 5);

    const tagChip = syntaxChips(screen).find((chip) =>
      (chip.textContent ?? "").includes("#规划"),
    );
    expect(tagChip).toBeDefined();
    if (!tagChip) throw new Error("expected a rendered tag chip");
    await screen.press(tagChip);

    await screen.waitFor(() => syntaxChips(screen).length === 4);
    expect(titleInput(screen).value).toBe(SAMPLE_TITLE);

    await screen.press(screen.getByText(CREATE_LABEL));
    expect(created).toHaveLength(1);
    expect(created[0]?.title).toBe("评审方案 #规划");
    expect(created[0]?.tags).toEqual([]);
  });

  test("an explicit priority chip overrides !p1 while the token still leaves the title", async () => {
    const { screen, created } = await renderCreateSheet();
    await screen.changeText(titleInput(screen), SAMPLE_TITLE);
    await screen.waitFor(() => syntaxChips(screen).length === 5);

    await screen.press(screen.getByText("P2"));
    await screen.press(screen.getByText(CREATE_LABEL));

    expect(created).toHaveLength(1);
    expect(created[0]?.priority).toBe("p2");
    expect(created[0]?.title).toBe("评审方案");
  });

  test("empty composer advertises the shared quick-syntax grammar", async () => {
    const { screen } = await renderCreateSheet();
    const hint = screen.getByTestId("task-create-syntax-hint");
    expect(hint.textContent ?? "").toContain("!");
    expect(hint.textContent ?? "").not.toContain("✕");
  });

  test("rapid double submit only calls onCreate once", async () => {
    let callCount = 0;
    let resolveCreate!: (ok: boolean) => void;
    const pendingCreate = new Promise<boolean>((resolve) => {
      resolveCreate = resolve;
    });
    const screen = await renderMobileScreen(
      <TaskCreateSheet
        visible
        spaces={[SPACE]}
        projects={[PROJECT]}
        defaultSpaceId={SPACE.id}
        isSubmitting={false}
        onClose={() => undefined}
        onCreate={() => {
          callCount += 1;
          return pendingCreate;
        }}
      />,
    );
    activeScreen = screen;
    await screen.waitFor(() => screen.queryByTestId("task-create-title-input"));
    await screen.changeText(titleInput(screen), "Single create only");
    const submitBtn = screen.getByText(CREATE_LABEL);
    await screen.press(submitBtn);
    await screen.press(submitBtn);
    expect(callCount).toBe(1);
    resolveCreate(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
});

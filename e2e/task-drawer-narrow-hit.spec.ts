import type { Page } from "@playwright/test";
import {
  apiJson,
  expect,
  getTodayLocalDate,
  test,
  uniqueSuffix,
} from "./fixtures.ts";
import { gotoAndWaitReady, waitForTwoFrames } from "./helpers/ui.ts";

test.use({ disableAnimations: true });

const HIT_INSET_PX = 4;
const NARROW_WIDTHS = [320, 360, 375, 390] as const;
const ALL_WIDTHS = [...NARROW_WIDTHS, 768] as const;
const LARGE_FONT_WIDTHS = [320, 390] as const;
const LARGE_FONT_ROOT_PX = 22;
const VIEWPORT_HEIGHT = 844;

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface MembersPayload {
  readonly members: readonly Record<string, unknown>[];
}

type Locale = "zh-CN" | "en-US";

const DETAIL_ARIA: Readonly<Record<Locale, string>> = {
  "zh-CN": "查看与编辑待办详情",
  "en-US": "Open task details",
};

const MORE_ACTIONS_ARIA: Readonly<Record<Locale, string>> = {
  "zh-CN": "更多待办操作",
  "en-US": "More task actions",
};

function overlapArea(a: Box, b: Box): number {
  const overlapWidth = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const overlapHeight = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return overlapWidth > 0 && overlapHeight > 0 ? overlapWidth * overlapHeight : 0;
}

async function boxOf(selector: string, page: Page, label: string): Promise<Box> {
  const box = await page.locator(selector).first().boundingBox();
  expect(box, `${label} must render a measurable bounding box`).not.toBeNull();
  return box as Box;
}

async function setLocale(page: Page, locale: Locale): Promise<void> {
  await page.addInitScript((nextLocale) => {
    window.localStorage.setItem("inkade:locale", nextLocale);
  }, locale);
}

async function openDrawer(
  page: Page,
  taskTitle: string,
  locale: Locale,
  fontSizePx?: number,
): Promise<void> {
  await gotoAndWaitReady(page, "/tasks", page.locator('[data-slot="task-item-card"]').first());
  if (fontSizePx) {
    await page.addStyleTag({
      content: `html, body { font-size: ${fontSizePx}px !important; }`,
    });
  }
  const card = page.locator('[data-slot="task-item-card"]', { hasText: taskTitle }).first();
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: DETAIL_ARIA[locale] }).click({ force: true });
  await expect(page.getByRole("dialog").first()).toBeVisible();
  await expect(page.getByTestId("task-detail-property-strip")).toBeVisible();
  await page.getByTestId("task-more-properties-toggle").click();
  await waitForTwoFrames(page);
}

async function expectDrawerInsideViewport(page: Page, width: number): Promise<void> {
  const drawer = await boxOf('[data-popup-kind="drawer"][data-slot="content"]', page, "drawer");
  expect(drawer.x, `[${width}px] drawer left edge inside viewport`).toBeGreaterThanOrEqual(-0.5);
  expect(drawer.x + drawer.width, `[${width}px] drawer right edge inside viewport`)
    .toBeLessThanOrEqual(width + 0.5);
  if (width < 640) {
    expect(drawer.width, `[${width}px] narrow drawer is full width`).toBeGreaterThanOrEqual(width - 1);
  }
  const docScrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(docScrollWidth, `[${width}px] no document horizontal overflow`)
    .toBeLessThanOrEqual(width + 1);
}

async function expectProjectTriggerContained(page: Page, width: number): Promise<void> {
  const drawer = await boxOf('[data-popup-kind="drawer"][data-slot="content"]', page, "drawer");
  const trigger = await boxOf('[data-testid="task-detail-project-select"]', page, "project trigger");
  expect(trigger.x, `[${width}px] project trigger starts inside drawer`).toBeGreaterThanOrEqual(drawer.x);
  expect(trigger.x + trigger.width, `[${width}px] project trigger right edge inside drawer`)
    .toBeLessThanOrEqual(drawer.x + drawer.width + 0.5);
  expect(trigger.x + trigger.width, `[${width}px] project trigger right edge inside viewport`)
    .toBeLessThanOrEqual(width + 0.5);

  const stripOverflow = await page.getByTestId("task-detail-property-strip").evaluate((el) => ({
    clientWidth: el.clientWidth,
    scrollWidth: el.scrollWidth,
  }));
  expect(stripOverflow.scrollWidth, `[${width}px] property strip has no internal horizontal overflow`)
    .toBeLessThanOrEqual(stripOverflow.clientWidth + 1);

  const truncation = await page
    .getByTestId("task-detail-project-select")
    .locator('[data-slot="value-text"]')
    .first()
    .evaluate((el) => {
      const styles = window.getComputedStyle(el);
      return {
        overflow: styles.overflow,
        textOverflow: styles.textOverflow,
        whiteSpace: styles.whiteSpace,
      };
    });
  expect(truncation.overflow, `[${width}px] project value clips overflow`).toBe("hidden");
  expect(truncation.textOverflow, `[${width}px] project value ellipsizes`).toBe("ellipsis");
  expect(truncation.whiteSpace, `[${width}px] project value stays on one line`).toBe("nowrap");
}

async function expectAssignedOwnerHitTargets(
  page: Page,
  width: number,
  ownerName: string,
  locale: Locale,
): Promise<void> {
  const assignee = await boxOf('[data-testid="task-human-assignee-select"]', page, "assignee trigger");
  const moreActionsSelector = `button[aria-label="${MORE_ACTIONS_ARIA[locale]}"]`;
  const moreActions = await boxOf(moreActionsSelector, page, "more actions trigger");
  expect(overlapArea(assignee, moreActions), `[${width}px] assignee/more-actions boxes must not overlap`)
    .toBe(0);
  if (width < 640) {
    expect(
      assignee.y + assignee.height <= moreActions.y || moreActions.y + moreActions.height <= assignee.y,
      `[${width}px] narrow assignee/more-actions must occupy separate rows`,
    ).toBe(true);
  }
  // Delegate entry moved into the More task actions portal menu; confirm it remains reachable.
  await page.locator(moreActionsSelector).first().click();
  const delegateItem = page.getByTestId("task-delegate-start-btn");
  await expect(delegateItem).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(delegateItem).toBeHidden();

  const samples = [
    { label: "center", x: assignee.x + assignee.width / 2, y: assignee.y + assignee.height / 2 },
    { label: "top-left", x: assignee.x + HIT_INSET_PX, y: assignee.y + HIT_INSET_PX },
    {
      label: "top-right",
      x: assignee.x + assignee.width - HIT_INSET_PX,
      y: assignee.y + HIT_INSET_PX,
    },
    {
      label: "bottom-left",
      x: assignee.x + HIT_INSET_PX,
      y: assignee.y + assignee.height - HIT_INSET_PX,
    },
    {
      label: "bottom-right",
      x: assignee.x + assignee.width - HIT_INSET_PX,
      y: assignee.y + assignee.height - HIT_INSET_PX,
    },
  ];
  const hits = await page.evaluate((points) => {
    const assigneeSelector = '[data-testid="task-human-assignee-select"]';
    return points.map((point) => {
      const stack = document.elementsFromPoint(point.x, point.y);
      const top = stack[0];
      return {
        label: point.label,
        topInAssignee: Boolean(top?.closest(assigneeSelector)),
        topTestId: (top as HTMLElement | undefined)?.dataset?.testid ?? top?.tagName ?? "none",
      };
    });
  }, samples);
  for (const hit of hits) {
    expect(
      hit.topInAssignee,
      `[${width}px] ${hit.label} sample must hit the assignee trigger, got ${hit.topTestId}`,
    ).toBe(true);
  }
  expect(ownerName.length, "long owner display name fixture is non-trivial").toBeGreaterThan(24);
}

async function expectAssigneeClickOpensOnlyPicker(
  page: Page,
  width: number,
  ownerName: string,
): Promise<void> {
  const assignee = await boxOf('[data-testid="task-human-assignee-select"]', page, "assignee trigger");
  await page.mouse.click(assignee.x + assignee.width / 2, assignee.y + assignee.height / 2);
  await expect(page.getByTestId("task-human-assignee-select"))
    .toHaveAttribute("aria-expanded", "true");
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  await expect(listbox.getByRole("option", { name: ownerName })).toBeVisible();
  await expect(page.getByTestId("task-delegate-host-select")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(listbox).toHaveCount(0);
}

async function expectNoteDoesNotOverlapSubtasks(page: Page, width: number): Promise<void> {
  const note = await boxOf(
    '[data-testid="task-detail-note-composer"] [data-slot="inkade-rich-composer-surface"]',
    page,
    "note composer",
  );
  const subtasks = await boxOf('[data-testid="task-detail-subtasks"]', page, "subtasks section");
  expect(overlapArea(note, subtasks), `[${width}px] note composer and subtasks must not overlap`)
    .toBe(0);
  expect(note.y + note.height, `[${width}px] subtasks start below the note composer`)
    .toBeLessThanOrEqual(subtasks.y + 0.5);
}

async function runDrawerAudit(
  page: Page,
  width: number,
  taskTitle: string,
  locale: Locale,
  ownerName: string,
  fontSizePx?: number,
): Promise<void> {
  await page.setViewportSize({ width, height: VIEWPORT_HEIGHT });
  await openDrawer(page, taskTitle, locale, fontSizePx);
  await expectAssignedOwnerHitTargets(page, width, ownerName, locale);
  await expectAssigneeClickOpensOnlyPicker(page, width, ownerName);
  await expectNoteDoesNotOverlapSubtasks(page, width);
  await expectDrawerInsideViewport(page, width);
  await expectProjectTriggerContained(page, width);
}

test("narrow task drawer keeps assignee hit target clear of delegate and viewport edges", async ({
  page,
  request,
  seeder,
}) => {
  const suffix = uniqueSuffix("p13narrow");
  const ownerName = `首席跨团队联合验收负责人-${suffix} · Cross-Team Acceptance Owner`;
  const projectName = `RD · 杭州数据中心灾备验收与跨团队联合演练项目-${suffix} · Long English Project Name`;
  const taskTitle = `演练验收 207 - Reconcile archived records 与导出记录，附检查清单及复核人签字-${suffix}`;

  const whoami = await apiJson<{
    readonly user?: { readonly id: string };
    readonly userId?: string;
  }>(request, "GET", "/api/v1/whoami");
  const ownerUserId = whoami.body.user?.id ?? whoami.body.userId;
  expect(ownerUserId, "E2E owner session exposes a user id").toBeTruthy();
  const membersRes = await apiJson<MembersPayload>(
    request,
    "GET",
    "/api/v1/workspaces/ws_default/members",
  );
  const longMembers = membersRes.body.members.map((member) => ({
    ...member,
    name: ownerName,
  }));
  await page.route("**/api/v1/workspaces/*/members", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ members: longMembers }),
    }),
  );

  const projectRes = await apiJson<{ readonly project: { readonly id: string } }>(
    request,
    "POST",
    "/api/v1/projects",
    { data: { spaceId: "spc_research", name: projectName, keyPrefix: "LNGP" } },
  );
  expect(projectRes.status).toBe(201);
  seeder.trackProject(projectRes.body.project.id);
  const taskRes = await apiJson<{ readonly task: { readonly id: string } }>(
    request,
    "POST",
    "/api/v1/tasks",
    {
      data: {
        spaceId: "spc_research",
        projectId: projectRes.body.project.id,
        title: taskTitle,
        assigneeId: ownerUserId,
        scheduledDate: getTodayLocalDate(),
        scheduledStartMin: 600,
        durationMin: 60,
      },
    },
  );
  expect(taskRes.status).toBe(201);
  seeder.trackTask(taskRes.body.task.id);

  const delegateRequests: string[] = [];
  await page.route("**/api/v1/tasks/*/delegate", (route) => {
    delegateRequests.push(route.request().url());
    return route.continue();
  });

  for (const locale of ["zh-CN", "en-US"] as const) {
    await setLocale(page, locale);
    for (const width of ALL_WIDTHS) {
      await runDrawerAudit(page, width, taskTitle, locale, ownerName);
    }
  }
  await setLocale(page, "zh-CN");
  for (const width of LARGE_FONT_WIDTHS) {
    await runDrawerAudit(
      page,
      width,
      taskTitle,
      "zh-CN",
      ownerName,
      LARGE_FONT_ROOT_PX,
    );
  }

  expect(delegateRequests, "clicking the assignee trigger must never call the delegate API")
    .toHaveLength(0);
});

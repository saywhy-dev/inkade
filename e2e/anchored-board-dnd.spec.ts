import {
  apiJson,
  expect,
  getTodayLocalDate,
  resetClientAppearanceAndLocale,
  test,
  uniqueSuffix,
} from "./fixtures.ts";

/** Center-grab drag must persist orderKey on within-column reorder and survive a reload. */
test("tasks board within-column reorder persists through orderKey", async ({
  page,
  request,
  seeder,
}) => {
  await resetClientAppearanceAndLocale(page);
  const suffix = uniqueSuffix("board-dnd");
  const today = getTodayLocalDate();
  const earliestTitle = `DnD-Earliest-${suffix}`;
  const latestTitle = `DnD-Latest-${suffix}`;

  const createTask = async (title: string, orderKey: string): Promise<void> => {
    const res = await apiJson<{ readonly task: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/tasks",
      {
        data: {
          orderKey,
          parseQuickSyntax: false,
          scheduledDate: today,
          spaceId: "spc_daily",
          title,
        },
      },
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    seeder.trackTask(res.body.task.id);
  };

  await createTask(earliestTitle, "a0");
  await createTask(latestTitle, "a1");

  await page.goto("/tasks");
  await expect(page.getByTestId("tasks-header")).toBeVisible();
  await page.getByRole("button", { name: "看板", exact: true }).click();
  const board = page.getByTestId("tasks-board-view");
  await expect(board).toBeVisible();
  const todayColumn = board.locator('[data-board-column="schedule:today"]');
  await expect(todayColumn).toBeVisible();

  const titleText = () => todayColumn.locator('[data-testid="task-card-title-text"]');
  await expect(titleText().filter({ hasText: earliestTitle })).toBeVisible();
  await expect(titleText().filter({ hasText: latestTitle })).toBeVisible();
  const before = await titleText().allTextContents();
  expect(before.indexOf(earliestTitle)).toBeLessThan(before.indexOf(latestTitle));

  const source = todayColumn
    .locator('[data-slot="task-item-card"]')
    .filter({ hasText: latestTitle });
  const target = todayColumn
    .locator('[data-slot="task-item-card"]')
    .filter({ hasText: earliestTitle });
  const targetBox = await target.boundingBox();
  expect(targetBox).not.toBeNull();

  const reorder = page.waitForResponse(
    (response) =>
      response.status() === 200 &&
      ((response.url().includes("/api/v1/sync/push") && response.request().method() === "POST") ||
        (response.url().includes("/api/v1/tasks/") && response.request().method() === "PATCH") ||
        (response.url().includes("/reorder") && response.request().method() === "POST")),
  );
  // `dragTo` starts from the card center by default and completes a native HTML5 drop.
  await source.dragTo(target, {
    targetPosition: { x: targetBox!.width / 2, y: 3 },
  });
  await reorder;

  await page.reload();
  await expect(page.getByTestId("tasks-header")).toBeVisible();
  await page.getByRole("button", { name: "看板", exact: true }).click();
  await expect(page.getByTestId("tasks-board-view")).toBeVisible();
  const after = await page
    .getByTestId("tasks-board-view")
    .locator('[data-board-column="schedule:today"] [data-testid="task-card-title-text"]')
    .allTextContents();
  expect(after.indexOf(latestTitle)).toBeLessThan(after.indexOf(earliestTitle));
});

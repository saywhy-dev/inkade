import { apiJson, expect, getTodayLocalDate, MOD_KEY, test, uniqueSuffix } from "./fixtures.ts";
import { waitForTwoFrames } from "./helpers/ui.ts";

interface AgendaTaskDto {
  readonly id: string;
  readonly title: string;
  readonly scheduledDate: string | null;
  readonly scheduledStartMin: number | null;
  readonly durationMin: number | null;
  readonly completedAt: string | null;
}

const AGENDA_SEAM_GROUP = "tasks-agenda";

async function readAgendaTask(
  request: Parameters<typeof apiJson>[0],
  taskId: string,
): Promise<AgendaTaskDto> {
  const res = await apiJson<{ task: AgendaTaskDto }>(request, "GET", `/api/v1/tasks/${taskId}`);
  expect(res.status, `agenda task lookup ${taskId}`).toBe(200);
  return res.body.task;
}

async function seedAgendaTask(
  request: Parameters<typeof apiJson>[0],
  seeder: { trackTask(taskId: string): void },
  title: string,
  today: string,
): Promise<string> {
  const res = await apiJson<{ task: AgendaTaskDto }>(request, "POST", "/api/v1/tasks", {
    data: {
      spaceId: "spc_research",
      title,
      descriptionMarkdown: "Agenda E2E",
      priority: "p1",
      scheduledDate: today,
      scheduledSlot: "morning",
      scheduledStartMin: 9 * 60,
      durationMin: 45,
      timezone: "Asia/Shanghai",
      parseQuickSyntax: false,
    },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  seeder.trackTask(res.body.task.id);
  return res.body.task.id;
}

test.describe("Enterprise Agenda calendar", () => {
  test("pixel seams, zero left stripes, 6 keyboard views, and anchored quick edit", async ({
    page,
    request,
    seeder,
  }) => {
    test.setTimeout(90_000);
    const today = getTodayLocalDate();
    const taskTitle = `Agenda 深度工作块-${uniqueSuffix("agenda")}`;
    const taskId = await seedAgendaTask(request, seeder, taskTitle, today);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/tasks?view=agenda");
    const agendaView = page.getByTestId("tasks-agenda-view");
    await expect(agendaView).toBeVisible();
    const pill = page.locator(".inkade-fc-task-event").filter({ hasText: taskTitle }).first();
    await expect(pill).toBeVisible();
    await waitForTwoFrames(page);

    // 1. Pane seam geometry: both 40px headers share one razor-straight baseline.
    const seams = await page
      .locator(`[data-pane-header][data-pane-seam-group="${AGENDA_SEAM_GROUP}"]`)
      .evaluateAll((nodes) => {
        const visible = nodes
          .filter((node) => {
            const rect = node.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          })
          .map((node) => ({
            rect: node.getBoundingClientRect(),
            scrollWidth: node.scrollWidth,
            clientWidth: node.clientWidth,
            flexWrap: window.getComputedStyle(node).flexWrap,
          }));
        const bottoms = visible.map((entry) => entry.rect.bottom);
        return {
          count: visible.length,
          bottomSpread:
            bottoms.length > 1
              ? Math.max(...bottoms) - Math.min(...bottoms)
              : Number.POSITIVE_INFINITY,
          heightDrift: Math.max(...visible.map((entry) => Math.abs(entry.rect.height - 40))),
          wrapped: visible.filter((entry) => entry.flexWrap !== "nowrap").length,
          clipped: visible.filter((entry) => entry.scrollWidth > entry.clientWidth + 1).length,
        };
      });
    expect(seams.count).toBeGreaterThanOrEqual(2);
    expect(seams.bottomSpread).toBeLessThanOrEqual(0.5);
    expect(seams.heightDrift).toBeLessThanOrEqual(0.5);
    expect(seams.wrapped).toBe(0);
    expect(seams.clipped).toBe(0);

    // 2. Event pills have no decorative left stripe; the first hour label is never clipped.
    const stripe = await pill.evaluate((el) => {
      const style = window.getComputedStyle(el);
      return {
        left: Number.parseFloat(style.borderLeftWidth),
        top: Number.parseFloat(style.borderTopWidth),
      };
    });
    expect(stripe.left).toBeLessThanOrEqual(1);
    expect(Math.abs(stripe.left - stripe.top)).toBeLessThanOrEqual(0.5);

    const hourLabel = await page
      .locator(".inkade-fc-container")
      .first()
      .evaluate((root) => {
        const container = root.getBoundingClientRect();
        const label = [...root.querySelectorAll<HTMLElement>(".inkade-fc-slot-header")].find((node) =>
          (node.textContent ?? "").trim().startsWith("09:00"),
        );
        if (!label) return null;
        const rect = label.getBoundingClientRect();
        return {
          visible:
            rect.height > 6 && rect.top >= container.top - 0.5 && rect.bottom <= container.bottom + 0.5,
        };
      });
    expect(hourLabel).not.toBeNull();
    expect(hourLabel!.visible).toBe(true);

    // 3. Keyboard view switching persists into the toolbar pressed state (and more-views menu for secondary views).
    const viewOption = (view: string) => page.locator(`[data-agenda-view-option="${view}"]`);
    const moreViewsTrigger = page.getByTestId("agenda-more-views-trigger");
    const secondaryViewLabels: Readonly<Record<string, RegExp>> = {
      timeGridThreeDay: /^三日$/,
      timeGridWorkWeek: /^工作日$/,
      listWeek: /^列表$/,
    };
    await page.locator('[data-testid="agenda-toolbar"] h3').click();
    for (const [key, view] of [
      ["3", "timeGridThreeDay"],
      ["w", "timeGridWeek"],
      ["m", "dayGridMonth"],
      ["a", "listWeek"],
      ["d", "timeGridDay"],
    ] as const) {
      await page.keyboard.press(key);
      const secondaryLabel = secondaryViewLabels[view];
      if (secondaryLabel) {
        await expect(moreViewsTrigger).toContainText(secondaryLabel);
        await moreViewsTrigger.click();
        const option = viewOption(view);
        await expect(option).toBeVisible();
        await expect(option.locator("svg")).toHaveCount(1);
        await page.keyboard.press("Escape");
        await expect(option).toBeHidden();
      } else {
        await expect(viewOption(view)).toHaveAttribute("aria-pressed", "true");
      }
    }
    await page.keyboard.press("t");
    await expect(viewOption("timeGridDay")).toHaveAttribute("aria-pressed", "true");

    // 4. A click on a block opens the light anchored popover, never the heavy detail drawer.
    await pill.click();
    const popover = page.getByTestId("agenda-event-popover");
    await expect(popover).toBeVisible();
    await expect(popover.locator('[data-testid="agenda-popover-title"]')).toHaveValue(taskTitle);
    await expect(popover).toHaveAttribute("data-agenda-anchored-popover", "");
    await expect(page.locator(".inkade-fc-container")).toBeVisible();
    expect(await popover.evaluate((el) => window.getComputedStyle(el).position)).toBe("fixed");

    // 4a. Inline duration step writes straight through to the task.
    await popover.getByRole("button", { name: "1h", exact: true }).click();
    await expect
      .poll(async () => (await readAgendaTask(request, taskId)).durationMin, { timeout: 10_000 })
      .toBe(60);

    // 4b. Inline completion toggles without opening the drawer.
    await popover.locator('[role="checkbox"]').click();
    await expect
      .poll(async () => (await readAgendaTask(request, taskId)).completedAt !== null, {
        timeout: 10_000,
      })
      .toBe(true);
    await popover.locator('[role="checkbox"]').click();
    await expect
      .poll(async () => (await readAgendaTask(request, taskId)).completedAt === null, {
        timeout: 10_000,
      })
      .toBe(true);

    // 4c. The sidebar backlog rail and Mini Month stay in place while a block is open.
    await expect(page.getByTestId("agenda-anytime-rail")).toBeVisible();
    await expect(page.getByTestId("agenda-mini-month")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(popover).toBeHidden();
  });

  test("slot creation, unschedule Toast Undo, and Cmd/Ctrl+Z restoration", async ({
    page,
    request,
    seeder,
  }) => {
    test.setTimeout(90_000);
    const today = getTodayLocalDate();
    const suffix = uniqueSuffix("agenda-slot");
    const taskTitle = `Agenda 排期块-${suffix}`;
    const slotTaskTitle = `Agenda 框选新建-${suffix}`;
    const taskId = await seedAgendaTask(request, seeder, taskTitle, today);

    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/tasks?view=agenda");
    const agendaView = page.getByTestId("tasks-agenda-view");
    await expect(agendaView).toBeVisible();
    const pill = page.locator(".inkade-fc-task-event").filter({ hasText: taskTitle }).first();
    await expect(pill).toBeVisible();
    await waitForTwoFrames(page);

    // 1. Single-click on empty slot must NOT open the create popover (D5 anti-misclick).
    const singleClickLane = page.locator('.inkade-fc-slot-lane[data-time="10:00:00"]').first();
    await expect(singleClickLane).toBeVisible();
    const singleBox = await singleClickLane.boundingBox();
    expect(singleBox).not.toBeNull();
    const singleX = singleBox!.x + Math.round(singleBox!.width * 0.5);
    const singleY = singleBox!.y + Math.max(2, Math.round(singleBox!.height / 2));
    await page.mouse.click(singleX, singleY);
    const composer = page.getByTestId("agenda-create-composer");
    await expect(composer).toHaveCount(0);

    // Fast native dblclick (<16ms) opens the anchored composer and stays open without trailing dismiss.
    const fastSlotLane = page.locator('.inkade-fc-slot-lane[data-time="11:00:00"]').first();
    await expect(fastSlotLane).toBeVisible();
    const fastBox = await fastSlotLane.boundingBox();
    expect(fastBox).not.toBeNull();
    const fastX = fastBox!.x + Math.round(fastBox!.width * 0.5);
    const fastY = fastBox!.y + Math.max(2, Math.round(fastBox!.height / 2));
    await page.mouse.dblclick(fastX, fastY);
    await expect(composer).toBeVisible();
    await waitForTwoFrames(page);
    await expect(composer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(composer).toBeHidden();

    // Human-paced double-click (16ms < Δt <= 400ms) opens the composer and keeps it open without
    // trailing dateClick #2 closing it via onBlankClick().
    const slotLane = page.locator('.inkade-fc-slot-lane[data-time="12:00:00"]').first();
    await expect(slotLane).toBeVisible();
    const laneBox = await slotLane.boundingBox();
    expect(laneBox).not.toBeNull();
    const slotX = laneBox!.x + Math.round(laneBox!.width * 0.5);
    const slotY = laneBox!.y + Math.max(2, Math.round(laneBox!.height / 2));
    await page.mouse.click(slotX, slotY);
    await expect(composer).toHaveCount(0);
    await waitForTwoFrames(page);
    await page.mouse.click(slotX, slotY);
    await expect(composer).toBeVisible();
    await waitForTwoFrames(page);
    await expect(composer).toBeVisible();
    await composer.locator("input").first().fill(slotTaskTitle);
    await composer.locator("input").first().press("Enter");
    await expect(composer).toBeHidden();

    await expect
      .poll(
        async () => {
          const res = await apiJson<{ tasks: readonly AgendaTaskDto[] }>(
            request,
            "GET",
            `/api/v1/tasks?limit=200&scheduledDate=${today}`,
          );
          return res.body.tasks.find((task) => task.title === slotTaskTitle) ?? null;
        },
        { timeout: 15_000 },
      )
      .not.toBeNull();
    const createdList = await apiJson<{ tasks: readonly AgendaTaskDto[] }>(
      request,
      "GET",
      `/api/v1/tasks?limit=200&scheduledDate=${today}`,
    );
    const createdTask = createdList.body.tasks.find((task) => task.title === slotTaskTitle);
    expect(createdTask).toBeDefined();
    expect(createdTask!.scheduledDate).toBe(today);
    expect(createdTask!.scheduledStartMin).toBeGreaterThanOrEqual(10 * 60);
    expect(createdTask!.scheduledStartMin).toBeLessThanOrEqual(12 * 60);
    expect(createdTask!.scheduledStartMin! % 15).toBe(0);

    // 2. Unschedule from the popover, then restore through the Toast Undo action.
    await pill.click();
    const popover = page.getByTestId("agenda-event-popover");
    await expect(popover).toBeVisible();
    await popover.getByRole("button", { name: "取消排期" }).click();
    const undoToastButton = page.getByRole("button", { name: "撤销", exact: true });
    await expect(undoToastButton).toBeVisible();
    await undoToastButton.click();
    await expect
      .poll(
        async () => {
          const task = await readAgendaTask(request, taskId);
          return `${task.scheduledDate ?? ""}:${task.scheduledStartMin ?? ""}`;
        },
        { timeout: 10_000 },
      )
      .toBe(`${today}:540`);

    // 3. Unschedule again and restore with Cmd/Ctrl+Z.
    await expect(pill).toBeVisible();
    await pill.click();
    await expect(popover).toBeVisible();
    await popover.getByRole("button", { name: "取消排期" }).click();
    await expect
      .poll(async () => (await readAgendaTask(request, taskId)).scheduledDate, { timeout: 10_000 })
      .toBeNull();
    await page.locator('[data-testid="agenda-toolbar"] h3').click();
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect
      .poll(
        async () => {
          const task = await readAgendaTask(request, taskId);
          return `${task.scheduledDate ?? ""}:${task.scheduledStartMin ?? ""}`;
        },
        { timeout: 10_000 },
      )
      .toBe(`${today}:540`);

    // 4. Mini Month marks the planned day as busy.
    const rail = page.getByTestId("agenda-anytime-rail");
    await expect(rail).toBeVisible();
    await expect(rail.locator(`[data-agenda-mini-day="${today}"]`)).toHaveAttribute(
      "data-busy",
      "true",
    );
  });

  test("all-day end resizer handle center extends scheduledEndDate without shifting scheduledDate", async ({
    page,
    request,
    seeder,
  }) => {
    test.setTimeout(90_000);
    const today = getTodayLocalDate();
    const parseUtc = (iso: string): Date => {
      const [y, m, d] = iso.split("-").map((n) => Number.parseInt(n, 10));
      return new Date(Date.UTC(y ?? 2026, (m ?? 1) - 1, d ?? 1));
    };
    const shiftIso = (iso: string, deltaDays: number): string => {
      const dt = parseUtc(iso);
      dt.setUTCDate(dt.getUTCDate() + deltaDays);
      return dt.toISOString().slice(0, 10);
    };
    // Anchor the multi-day task on Tuesday of the current ISO week so the end handle has room to drag right.
    const todayDow = parseUtc(today).getUTCDay();
    const mondayOffset = todayDow === 0 ? -6 : 1 - todayDow;
    const startDate = shiftIso(today, mondayOffset + 1);
    const endDate = shiftIso(startDate, 1);
    const expectedNewEnd = shiftIso(startDate, 2);
    const title = `AllDayResize-${uniqueSuffix("resizer")}`;
    const createRes = await apiJson<{ task: AgendaTaskDto & { readonly scheduledEndDate: string | null } }>(
      request,
      "POST",
      "/api/v1/tasks",
      {
        data: {
          spaceId: "spc_research",
          title,
          scheduledDate: startDate,
          scheduledEndDate: endDate,
          parseQuickSyntax: false,
        },
      },
    );
    expect(createRes.status).toBe(201);
    const taskId = createRes.body.task.id;
    seeder.trackTask(taskId);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/tasks?view=agenda");
    await expect(page.getByTestId("tasks-agenda-view")).toBeVisible();
    await page.getByText(/周视图|Week/i).first().click();
    const eventPill = page.locator(".inkade-fc-untimed-event, .inkade-fc-task-event").filter({ hasText: title }).first();
    await expect(eventPill).toBeVisible();
    await eventPill.hover();
    await waitForTwoFrames(page);

    const handleInfo = await page.evaluate((targetTitle) => {
      const pill = Array.from(
        document.querySelectorAll(".inkade-fc-untimed-event, .inkade-fc-task-event"),
      ).find((el) => (el.textContent ?? "").includes(targetTitle));
      const resizer = pill?.querySelector<HTMLElement>(".inkade-fc-allday-resizer-end") ?? null;
      if (!resizer) return null;
      const r = resizer.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      const dayCols = Array.from(document.querySelectorAll("th"))
        .map((th) => th.getBoundingClientRect().width)
        .filter((w) => w > 60 && w < 260);
      return {
        x: r.x + r.width / 2,
        y: r.y + r.height / 2,
        width: r.width,
        hitIsResizer: hit === resizer,
        colW: dayCols.length > 0 ? dayCols[dayCols.length - 1]! : 122,
      };
    }, title);

    expect(handleInfo).not.toBeNull();
    expect(handleInfo!.hitIsResizer).toBe(true);

    await page.mouse.move(handleInfo!.x, handleInfo!.y);
    await page.mouse.down();
    await page.mouse.move(handleInfo!.x + handleInfo!.colW, handleInfo!.y, { steps: 12 });
    await page.mouse.up();

    await expect
      .poll(
        async () => {
          const res = await apiJson<{
            task: { readonly scheduledDate: string | null; readonly scheduledEndDate: string | null };
          }>(request, "GET", `/api/v1/tasks/${taskId}`);
          return `${res.body.task.scheduledDate ?? ""}..${res.body.task.scheduledEndDate ?? ""}`;
        },
        { timeout: 10_000 },
      )
      .toBe(`${startDate}..${expectedNewEnd}`);
  });
});

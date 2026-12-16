import { afterEach, describe, expect, test } from "bun:test";
import { createExecutionContext } from "../../application/execution-context.ts";
import { createPostCommitQueue } from "../../application/post-commit.ts";
import {
  fixtureRegistry,
  ICS_FIXTURE,
  type PipelineFixture,
} from "../../test/command-pipeline-fixture.ts";
import {
  createCalendarRefreshCommand,
  type CalendarRefreshCommandInput,
  type CalendarRefreshCommandOutput,
  type PreparedCalendarRefresh,
} from "./commands.ts";

const fixtures = fixtureRegistry();

afterEach(() => {
  fixtures.closeAll();
});

async function fixture(): Promise<PipelineFixture> {
  return fixtures.next();
}

const LAST_MODIFIED = "Wed, 25 Nov 2026 00:00:00 GMT";

function syncWanted(
  command: ReturnType<typeof createCalendarRefreshCommand>,
  input: CalendarRefreshCommandInput,
  prepared: PreparedCalendarRefresh,
  output: CalendarRefreshCommandOutput,
): boolean {
  const spec = command.mutatesSync;
  return typeof spec === "function" ? spec(input, prepared, output) : spec === true;
}

describe("calendar refresh command prepare contract", () => {
  test("304 response carries both validators and never asks for a sync poke", async () => {
    const f = await fixture();
    const subscription = await f.kernel.work.createCalendarSubscription(f.workspaceId, {
      name: "304 feed",
      url: "https://calendar.example.com/304.ics",
      color: "amber",
      enabled: true,
    });
    const command = createCalendarRefreshCommand({
      fetchIcs: () => ({ notModified: true, etag: '"v304"', lastModified: LAST_MODIFIED }),
    });
    const input: CalendarRefreshCommandInput = { subscriptionId: subscription.id };
    const prepared = await command.prepare!({
      kernel: f.kernel,
      principal: f.principal,
      input,
      execCtx: createExecutionContext({ transport: "system" }),
      postCommit: createPostCommitQueue(),
    });
    const output: CalendarRefreshCommandOutput = { subscription, syncedCount: 0 };

    expect(prepared.notModified).toBe(true);
    expect(prepared.etag).toBe('"v304"');
    expect(prepared.lastModified).toBe(LAST_MODIFIED);
    expect(syncWanted(command, input, prepared, output)).toBe(false);
  });

  test("200 response carries both validators and asks for a sync poke", async () => {
    const f = await fixture();
    const subscription = await f.kernel.work.createCalendarSubscription(f.workspaceId, {
      name: "200 feed",
      url: "https://calendar.example.com/200.ics",
      color: "amber",
      enabled: true,
    });
    const command = createCalendarRefreshCommand({
      fetchIcs: () => ({
        notModified: false,
        etag: '"v200"',
        lastModified: LAST_MODIFIED,
        rawText: ICS_FIXTURE,
      }),
    });
    const input: CalendarRefreshCommandInput = { subscriptionId: subscription.id };
    const prepared = await command.prepare!({
      kernel: f.kernel,
      principal: f.principal,
      input,
      execCtx: createExecutionContext({ transport: "system" }),
      postCommit: createPostCommitQueue(),
    });
    const output: CalendarRefreshCommandOutput = { subscription, syncedCount: 1 };

    expect(prepared.notModified).toBe(false);
    expect(prepared.etag).toBe('"v200"');
    expect(prepared.lastModified).toBe(LAST_MODIFIED);
    expect(prepared.records).toHaveLength(1);
    expect(syncWanted(command, input, prepared, output)).toBe(true);
  });
});

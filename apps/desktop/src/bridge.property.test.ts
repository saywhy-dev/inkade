import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { CORE_ENTITY_TYPES, adeKindSchema } from "@inkade/core";
import {
  formatInkadeDeepLink,
  parseInkadeDeepLink,
  type DistributiveOmit,
  type InkadeDeepLinkRoute,
} from "./bridge.ts";

const FC_OPTS = { seed: 42, numRuns: 100 } as const;

type FormattableRoute = DistributiveOmit<InkadeDeepLinkRoute, "webPath">;

const nonEmptyTrimmedArb = fc
  .stringMatching(/^[a-zA-Z0-9][a-zA-Z0-9 _.:/?&=@+#-]{0,28}[a-zA-Z0-9]$/)
  .filter((s) => s.trim() === s && s !== "." && s !== "..");

const idSegmentArb = fc
  .stringMatching(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,24}$/)
  .filter((s) => s !== "." && s !== "..");

const validDailyDateArb = fc
  .integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2035, 11, 31) })
  .map((ms) => new Date(ms).toISOString().slice(0, 10));

const validAdeKindArb = fc.oneof(
  fc.constantFrom("cursor", "claude-code", "codex", "opencode", "bb", "paseo", "any"),
  fc
    .stringMatching(/^[a-z0-9][a-z0-9._-]{0,18}[a-z0-9]$/)
    .filter((s) => adeKindSchema.safeParse(s).success),
);

const httpUrlArb = fc
  .tuple(
    fc.constantFrom("http", "https"),
    fc.stringMatching(/^[a-z0-9]{2,10}$/),
    fc.stringMatching(/^[a-z0-9/_-]{0,16}$/),
  )
  .map(([s, host, path]) => `${s}://${host}.example.com/${path}`);

describe("@inkade/desktop bridge deep-link round-trip (property-based)", () => {
  test("parseInkadeDeepLink(formatInkadeDeepLink(route)) round-trips core fields across all route kinds", () => {
    const dailyRouteArb: fc.Arbitrary<FormattableRoute> = fc
      .record({
        date: fc.option(validDailyDateArb, { nil: undefined }),
        nodeId: fc.option(idSegmentArb, { nil: undefined }),
      })
      .map(({ date, nodeId }) => ({
        kind: "daily" as const,
        ...(date ? { date } : {}),
        ...(nodeId ? { nodeId } : {}),
      }));

    const docRouteArb: fc.Arbitrary<FormattableRoute> = idSegmentArb.map((tail) => ({
      kind: "document" as const,
      documentId: `doc_${tail}`,
    }));

    const threadRouteArb: fc.Arbitrary<FormattableRoute> = fc
      .tuple(validAdeKindArb, idSegmentArb)
      .map(([adeKind, externalThreadId]) => ({
        kind: "thread" as const,
        adeKind,
        externalThreadId,
      }));

    const captureRouteArb: fc.Arbitrary<FormattableRoute> = fc
      .record({
        title: fc.option(nonEmptyTrimmedArb, { nil: undefined }),
        text: fc.option(nonEmptyTrimmedArb, { nil: undefined }),
        url: fc.option(httpUrlArb, { nil: undefined }),
        spaceId: fc.option(idSegmentArb, { nil: undefined }),
      })
      .map(({ title, text, url, spaceId }) => ({
        kind: "capture" as const,
        ...(title ? { title } : {}),
        ...(text ? { text } : {}),
        ...(url ? { url } : {}),
        ...(spaceId ? { spaceId } : {}),
      }));

    const inboxRouteArb: fc.Arbitrary<FormattableRoute> = fc
      .record({
        title: fc.option(nonEmptyTrimmedArb, { nil: undefined }),
        text: fc.option(nonEmptyTrimmedArb, { nil: undefined }),
        url: fc.option(httpUrlArb, { nil: undefined }),
      })
      .map(({ title, text, url }) => ({
        kind: "inbox" as const,
        ...(title ? { title } : {}),
        ...(text ? { text } : {}),
        ...(url ? { url } : {}),
      }));

    const tasksRouteArb: fc.Arbitrary<FormattableRoute> = fc.constant({
      kind: "tasks" as const,
    });

    const settingsRouteArb: fc.Arbitrary<FormattableRoute> = fc
      .option(idSegmentArb, { nil: undefined })
      .map((section) => ({
        kind: "settings" as const,
        ...(section ? { section } : {}),
      }));

    const taskRouteArb: fc.Arbitrary<FormattableRoute> = fc
      .tuple(idSegmentArb, fc.option(idSegmentArb, { nil: undefined }))
      .map(([tail, cmt]) => ({
        kind: "task" as const,
        taskId: `tsk_${tail}`,
        ...(cmt ? { commentId: `cmt_${cmt}` } : {}),
      }));

    const projectRouteArb: fc.Arbitrary<FormattableRoute> = fc
      .tuple(idSegmentArb, fc.option(idSegmentArb, { nil: undefined }))
      .map(([tail, cmt]) => ({
        kind: "project" as const,
        projectId: `prj_${tail}`,
        ...(cmt ? { commentId: `cmt_${cmt}` } : {}),
      }));

    const entityRouteArb: fc.Arbitrary<FormattableRoute> = fc
      .tuple(fc.constantFrom(...CORE_ENTITY_TYPES.values), idSegmentArb)
      .map(([entityType, entityId]) => ({
        kind: "entity" as const,
        entityType,
        entityId,
      }));

    const utilityRouteArb: fc.Arbitrary<FormattableRoute> = fc.constantFrom(
      { kind: "graph" as const },
      { kind: "ask" as const },
      { kind: "connect" as const },
      { kind: "trash" as const },
    );

    const allRoutesArb = fc.oneof(
      dailyRouteArb,
      docRouteArb,
      taskRouteArb,
      projectRouteArb,
      entityRouteArb,
      threadRouteArb,
      captureRouteArb,
      inboxRouteArb,
      tasksRouteArb,
      utilityRouteArb,
      settingsRouteArb,
    );

    fc.assert(
      fc.property(allRoutesArb, (route) => {
        const formatted = formatInkadeDeepLink(route);
        expect(formatted.startsWith("inkade://")).toBe(true);

        const parsed = parseInkadeDeepLink(formatted);
        expect(parsed).not.toBeNull();
        expect(parsed!.kind).toBe(route.kind);
        expect(parsed!.webPath.startsWith("/")).toBe(true);

        const { webPath: _webPath, ...coreFields } = parsed!;
        expect(coreFields).toEqual(route);
      }),
      FC_OPTS,
    );
  });

  test("parseInkadeDeepLink rejects non-inkade schemes and unknown hosts deterministically", () => {
    const nonInkadeUrlArb = fc.oneof(
      fc.constantFrom(
        "",
        "   ",
        "https://inkade.app/daily",
        "http://localhost:3000/docs/1",
        "javascript:alert(1)",
        "file:///etc/passwd",
        "inkade://unknown-host/foo",
        "inkade://doc",
        "inkade://daily/2026-02-30",
      ),
      fc
        .tuple(fc.constantFrom("http", "https", "ftp", "mailto"), idSegmentArb)
        .map(([scheme, tail]) => `${scheme}://${tail}.example.com/path`),
    );

    fc.assert(
      fc.property(nonInkadeUrlArb, (raw) => {
        expect(parseInkadeDeepLink(raw)).toBeNull();
      }),
      FC_OPTS,
    );
  });
});

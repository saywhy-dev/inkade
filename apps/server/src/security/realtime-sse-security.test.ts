import { Writable } from "node:stream";
import { describe, expect, test } from "bun:test";
import {
  asAuditBatchId,
  asBriefingJobId,
  asBriefingRunId,
  asEventId,
  asUserId,
  asWorkspaceId,
  summarizeEffectiveScope,
  type InkadeEvent,
} from "@inkade/core";
import { INKADE_EMBED_PROTOCOL } from "@inkade/core/pure";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { createServerLogger } from "../logger.ts";
import { isEventVisibleToScope } from "../realtime/sse-hub.ts";
import {
  registerAutoCleanup,
  startTestServer,
  subscribeSseUntil,
  waitForCondition,
} from "../test/harness.ts";

registerAutoCleanup();

describe("Security: Realtime SSE isolation, revocation, replay & logger redaction", () => {
  test("SSE preferences events never broadcast principalKey to foreign subscribers and isolate Last-Event-ID replay", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-sec-prefs-sse-" });
    const ownerSdk = createInkadeClient({ baseUrl });

    const { token: tokenARecord, rawToken: tokenA } = await ownerSdk.tokens.create({
      name: "prefs-agent-a",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const { rawToken: tokenB } = await ownerSdk.tokens.create({
      name: "prefs-agent-b",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.daily],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const tokenASdk = createInkadeClient({ baseUrl, token: tokenA });
    const [sseOwner, sseA, sseB] = await Promise.all([
      subscribeSseUntil({ baseUrl }),
      subscribeSseUntil({ baseUrl, token: tokenA }),
      subscribeSseUntil({ baseUrl, token: tokenB }),
    ]);

    try {
      await ownerSdk.preferences.update({ tasks: { viewMode: "board" } });
      await sseOwner.waitForEvent(
        (e) => e.type === "entity.changed" && e.payload.entity === "preferences",
        "owner preferences invalidation",
      );

      // Flush both foreign SSE streams deterministically via canary document events
      const canaryA1 = await ownerSdk.documents.create({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Canary Research 1",
        contentMarkdown: "canary",
      });
      const canaryB1 = await ownerSdk.documents.create({
        spaceId: DEFAULT_SPACE_IDS.daily,
        kind: "article",
        title: "Canary Daily 1",
        contentMarkdown: "canary",
      });
      await Promise.all([
        sseA.waitForEvent((e) => e.documentId === canaryA1.id, "canaryA1 on sseA"),
        sseB.waitForEvent((e) => e.documentId === canaryB1.id, "canaryB1 on sseB"),
      ]);

      const ownerPrefEvents = sseOwner.events.filter(
        (e): e is InkadeEvent<"entity.changed"> =>
          e.type === "entity.changed" && e.payload.entity === "preferences",
      );
      expect(ownerPrefEvents).toHaveLength(1);
      expect(ownerPrefEvents[0]!.payload.entityId).toBeNull();

      expect(
        sseA.events.some((e) => e.type === "entity.changed" && e.payload.entity === "preferences"),
      ).toBe(false);
      expect(
        sseB.events.some((e) => e.type === "entity.changed" && e.payload.entity === "preferences"),
      ).toBe(false);

      // Token A updates its own preferences -> only Token A receives it
      await tokenASdk.preferences.update({ threads: { viewMode: "conflicts" } });
      await sseA.waitForEvent(
        (e) => e.type === "entity.changed" && e.payload.entity === "preferences",
        "tokenA preferences invalidation",
      );

      // Flush owner & tokenB SSE streams deterministically via canary doc in Daily
      const canaryB2 = await ownerSdk.documents.create({
        spaceId: DEFAULT_SPACE_IDS.daily,
        kind: "article",
        title: "Canary Daily 2",
        contentMarkdown: "canary",
      });
      await Promise.all([
        sseOwner.waitForEvent((e) => e.documentId === canaryB2.id, "canaryB2 on sseOwner"),
        sseB.waitForEvent((e) => e.documentId === canaryB2.id, "canaryB2 on sseB"),
      ]);

      const tokenAPrefEvents = sseA.events.filter(
        (e): e is InkadeEvent<"entity.changed"> =>
          e.type === "entity.changed" && e.payload.entity === "preferences",
      );
      expect(tokenAPrefEvents).toHaveLength(1);
      expect(tokenAPrefEvents[0]!.payload.entityId).toBeNull();
      expect(
        sseOwner.events.filter((e) => e.type === "entity.changed" && e.payload.entity === "preferences"),
      ).toHaveLength(1);
      expect(
        sseB.events.some((e) => e.type === "entity.changed" && e.payload.entity === "preferences"),
      ).toBe(false);

      // Last-Event-ID replay isolates preferences events per principal
      const missed = instance.sseHub.getEventsSince(0, asWorkspaceId("ws_default"));
      const visibleToB = await instance.sseHub.filterEventsForScope(
        missed,
        asWorkspaceId("ws_default"),
        { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
        { tokenId: "tok_other" as never, userId: null, embedSessionId: null },
      );
      expect(
        visibleToB.some((e) => e.type === "entity.changed" && e.payload.entity === "preferences"),
      ).toBe(false);

      // Legacy entityId principalKey is also gated by isEventVisibleToScope
      const legacyEvent: InkadeEvent<"entity.changed"> = {
        seq: 99,
        eventId: asEventId("evt_legacy"),
        workspaceId: asWorkspaceId("ws_default"),
        spaceId: null,
        actorType: "agent",
        timestamp: new Date().toISOString(),
        type: "entity.changed",
        payload: {
          entity: "preferences",
          action: "updated",
          entityId: `token:${tokenARecord.id}`,
          entitySubtype: null,
          target: null,
          relatedDocumentId: null,
          commentId: null,
          taskId: null,
          projectId: null,
          targetTokenId: null,
          targetUserId: null,
          meta: null,
        },
      };
      expect(
        isEventVisibleToScope(
          legacyEvent,
          { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
          [],
          { tokenId: tokenARecord.id, userId: null },
        ),
      ).toBe(true);
      expect(
        isEventVisibleToScope(
          legacyEvent,
          { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
          [],
          { tokenId: null, userId: asUserId("usr_local_owner") },
        ),
      ).toBe(false);
    } finally {
      sseOwner.close();
      sseA.close();
      sseB.close();
    }
  });

  test("Logger redacts req.headers.cookie, authorization, and URL query token/ticket", () => {
    const logChunks: string[] = [];
    const sinkStream = new Writable({
      write(chunk: Buffer | Uint8Array | string, _encoding, cb) {
        logChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
        cb();
      },
    });
    const testLogger = createServerLogger({ level: "info", destination: sinkStream });
    testLogger.info(
      {
        url: "http://127.0.0.1/api/v1/events?token=ink_secret_token&ticket=etk_secret_ticket&ok=1",
        req: {
          url: "/api/v1/events?ticket=etk_nested_ticket",
          headers: {
            cookie: "better-auth.session_token=super_secret_cookie",
            authorization: "Bearer ink_secret_bearer",
          },
        },
      },
      "sse audit test",
    );
    const loggedText = logChunks.join("");
    expect(loggedText).not.toContain("ink_secret_token");
    expect(loggedText).not.toContain("etk_secret_ticket");
    expect(loggedText).not.toContain("etk_nested_ticket");
    expect(loggedText).not.toContain("super_secret_cookie");
    expect(loggedText).not.toContain("ink_secret_bearer");
    expect(loggedText).toContain("[REDACTED]");
  });

  test("SSE rejects revoked token on connect (401), closes active stream via onRevoked, and filters Last-Event-ID replay for embed.shell_event & briefing.wakeup", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-sec-sse-revoked-replay-" });
    const adminSdk = createInkadeClient({ baseUrl });

    // 1. Revoked token initial connect -> 401
    const { token: revokedRec, rawToken: revokedRaw } = await adminSdk.tokens.create({
      name: "sse-initial-revoked",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    await adminSdk.tokens.revoke(revokedRec.id);
    const initialRevokedRes = await fetch(`${baseUrl}/api/v1/events`, {
      headers: { authorization: `Bearer ${revokedRaw}` },
    });
    expect(initialRevokedRes.status).toBe(401);

    // 2. Active SSE stream closed immediately via onRevoked when token is revoked mid-stream
    const { token: liveRec, rawToken: liveRaw } = await adminSdk.tokens.create({
      name: "sse-midstream-revoke",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const controller = new AbortController();
    const liveRes = await fetch(`${baseUrl}/api/v1/events`, {
      headers: { authorization: `Bearer ${liveRaw}` },
      signal: controller.signal,
    });
    expect(liveRes.status).toBe(200);
    const reader = liveRes.body!.getReader();
    const decoder = new TextDecoder();

    // Wait for ": connected" banner
    const firstChunk = await reader.read();
    expect(firstChunk.done).toBe(false);
    expect(decoder.decode(firstChunk.value)).toContain(": connected");

    // Revoke token mid-stream, then publish an event to trigger dispatch -> onRevoked -> stream.close()
    await adminSdk.tokens.revoke(liveRec.id);
    const postRevokeDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "SECRET_POST_REVOKE_SSE",
      contentMarkdown: "Must never reach revoked SSE subscriber",
    });

    const receivedAfterRevoke: string[] = [];
    await waitForCondition(
      async () => {
        const next = await reader.read();
        if (next.value) {
          receivedAfterRevoke.push(decoder.decode(next.value));
        }
        return next.done;
      },
      { label: "SSE stream closed after token revocation" },
    );
    const tailText = receivedAfterRevoke.join("");
    expect(tailText).not.toContain("SECRET_POST_REVOKE_SSE");
    expect(tailText).not.toContain(postRevokeDoc.id);
    controller.abort();

    // 3. Last-Event-ID replay filters embed.shell_event (by embedSessionId/targetTokenId) and briefing.wakeup (by space)
    const { token: tokARec, rawToken: tokARaw } = await adminSdk.tokens.create({
      name: "sse-replay-a",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const { token: tokBRec, rawToken: tokBRaw } = await adminSdk.tokens.create({
      name: "sse-replay-b",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const sdkA = createInkadeClient({ baseUrl, token: tokARaw });
    const sdkB = createInkadeClient({ baseUrl, token: tokBRaw });
    const ticketA = await sdkA.auth.createEmbedTicket();
    const sessionA = await createInkadeClient({ baseUrl }).auth.exchangeEmbedTicket(ticketA.ticket);
    const ticketB = await sdkB.auth.createEmbedTicket();
    const sessionB = await createInkadeClient({ baseUrl }).auth.exchangeEmbedTicket(ticketB.ticket);

    const beforeSeq = instance.sseHub.currentSeq;

    // Publish targeted embed.shell_event for Token A & Session A
    instance.sseHub.publish({
      type: "embed.shell_event",
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: DEFAULT_SPACE_IDS.research,
      actorType: "agent",
      payload: {
        direction: "host_to_inkade",
        embedSessionId: sessionA.embedSessionId!,
        targetTokenId: tokARec.id,
        targetUserId: null,
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "host.goto_anchor",
          payload: { documentId: postRevokeDoc.id },
        },
      },
    });
    // Publish briefing.wakeup in Research (authorized for A, forbidden for B)
    const allSpaces = await instance.kernel.workspaceAuth.listSpaces(asWorkspaceId("ws_default"), {
      includeArchived: true,
    });
    const researchScopeSummary = summarizeEffectiveScope(tokARec.scope, allSpaces);
    const inboxScopeSummary = summarizeEffectiveScope(tokBRec.scope, allSpaces);
    instance.sseHub.publish({
      type: "briefing.wakeup",
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: DEFAULT_SPACE_IDS.research,
      actorType: "agent",
      payload: {
        jobId: asBriefingJobId("job_research_replay"),
        runId: asBriefingRunId("run_research_replay"),
        jobName: "Research Replay Briefing",
        batchId: asAuditBatchId("bat_research_replay"),
        bindingId: null,
        prompt: "Summarize research",
        allowedDocumentIds: [],
        contextPackSlugs: [],
        target: {
          mode: "space_article",
          sectionHeading: "Briefing",
          targetSpaceId: DEFAULT_SPACE_IDS.research,
          titleTemplate: "Research Briefing {{date}}",
          tags: [],
        },
        scopeSummary: researchScopeSummary,
      },
    });
    // Publish briefing.wakeup in Inbox (authorized for B, forbidden for A)
    instance.sseHub.publish({
      type: "briefing.wakeup",
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: DEFAULT_SPACE_IDS.inbox,
      actorType: "agent",
      payload: {
        jobId: asBriefingJobId("job_inbox_replay"),
        runId: asBriefingRunId("run_inbox_replay"),
        jobName: "Inbox Replay Briefing",
        batchId: asAuditBatchId("bat_inbox_replay"),
        bindingId: null,
        prompt: "Summarize inbox",
        allowedDocumentIds: [],
        contextPackSlugs: [],
        target: {
          mode: "space_article",
          sectionHeading: "Briefing",
          targetSpaceId: DEFAULT_SPACE_IDS.inbox,
          titleTemplate: "Inbox Briefing {{date}}",
          tags: [],
        },
        scopeSummary: inboxScopeSummary,
      },
    });

    const readReplayedSseEvents = async (
      token: string,
      useQueryParam: boolean,
    ): Promise<InkadeEvent[]> => {
      const abort = new AbortController();
      const url = useQueryParam
        ? `${baseUrl}/api/v1/events?lastEventId=${beforeSeq}`
        : `${baseUrl}/api/v1/events`;
      const res = await fetch(url, {
        headers: {
          authorization: `Bearer ${token}`,
          ...(useQueryParam ? {} : { "last-event-id": String(beforeSeq) }),
        },
        signal: abort.signal,
      });
      expect(res.status).toBe(200);
      const r = res.body!.getReader();
      const dec = new TextDecoder();
      let buf = "";
      const events: InkadeEvent[] = [];
      // Publish a workspace canary so we know replay + flush finished deterministically
      const readLoop = (async () => {
        while (true) {
          const chunk = await r.read();
          if (chunk.done) break;
          buf += dec.decode(chunk.value, { stream: true });
          const frames = buf.split("\n\n");
          buf = frames.pop() ?? "";
          for (const frame of frames) {
            const dataLine = frame
              .split("\n")
              .find((line) => line.startsWith("data:"));
            if (dataLine) {
              events.push(JSON.parse(dataLine.slice(5).trim()) as InkadeEvent);
            }
          }
          if (events.some((e) => e.type === "briefing.wakeup")) {
            break;
          }
        }
      })();
      await waitForCondition(() => events.some((e) => e.type === "briefing.wakeup"), {
        label: "replayed SSE briefing.wakeup received",
      });
      abort.abort();
      await readLoop.catch(() => {});
      return events;
    };

    const replayedForA = await readReplayedSseEvents(sessionA.accessToken, false);
    expect(
      replayedForA.some(
        (e) =>
          e.type === "embed.shell_event" &&
          e.payload.embedSessionId === sessionA.embedSessionId,
      ),
    ).toBe(true);
    expect(
      replayedForA.some(
        (e) => e.type === "briefing.wakeup" && e.payload.jobName === "Research Replay Briefing",
      ),
    ).toBe(true);
    expect(
      replayedForA.some(
        (e) => e.type === "briefing.wakeup" && e.payload.jobName === "Inbox Replay Briefing",
      ),
    ).toBe(false);

    const replayedForB = await readReplayedSseEvents(sessionB.accessToken, true);
    expect(replayedForB.some((e) => e.type === "embed.shell_event")).toBe(false);
    expect(
      replayedForB.some(
        (e) => e.type === "briefing.wakeup" && e.payload.jobName === "Inbox Replay Briefing",
      ),
    ).toBe(true);
    expect(
      replayedForB.some(
        (e) => e.type === "briefing.wakeup" && e.payload.jobName === "Research Replay Briefing",
      ),
    ).toBe(false);
    expect(tokBRec.id).not.toBe(tokARec.id);
  });
});

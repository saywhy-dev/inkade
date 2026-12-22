import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_USER_PREFERENCES } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient, InkadeApiError } from "@inkade/sdk";
import { cleanupAllTestServers, startTestServer } from "./test/harness.ts";

afterEach(cleanupAllTestServers);

describe("Phase 36 — User Preferences Server Persistence & SSE Sync", () => {
  test("reads defaults, deep-merges PATCH updates, validates payload, and isolates principals", async () => {
    const { baseUrl } = await startTestServer();
    const ownerClient = createInkadeClient({ baseUrl });

    const initial = await ownerClient.preferences.get();
    expect(initial.updatedAt).toBeNull();
    expect(initial.preferences).toEqual(DEFAULT_USER_PREFERENCES);

    const updated1 = await ownerClient.preferences.update({
      tasks: { viewMode: "board", boardGroupBy: "priority" },
      daily: { focusRailOpen: true, viewMode: "document" },
      layout: { workspaceCanvasWidth: "centered", sidebarMode: "doc" },
      reader: { measure: "full", paper: "sepia" },
    });
    expect(updated1.updatedAt).not.toBeNull();
    expect(updated1.preferences.tasks.viewMode).toBe("board");
    expect(updated1.preferences.tasks.boardGroupBy).toBe("priority");
    expect(updated1.preferences.daily.focusRailOpen).toBe(true);
    expect(updated1.preferences.daily.viewMode).toBe("document");
    expect(updated1.preferences.layout.workspaceCanvasWidth).toBe("centered");
    expect(updated1.preferences.layout.sidebarMode).toBe("doc");
    expect(updated1.preferences.reader.measure).toBe("full");

    // Second partial patch keeps untouched nested fields intact
    const updated2 = await ownerClient.preferences.update({
      library: { viewMode: "table", sortBy: "title", sortDir: "asc" },
      inbox: { defaultTab: "clips" },
    });
    expect(updated2.preferences.tasks.viewMode).toBe("board");
    expect(updated2.preferences.library.viewMode).toBe("table");
    expect(updated2.preferences.library.sortBy).toBe("title");
    expect(updated2.preferences.inbox.defaultTab).toBe("clips");
    expect(updated2.preferences.reader.measure).toBe("full");

    // Invalid preference enum value is rejected cleanly with 400
    let validationErr: unknown = null;
    try {
      await ownerClient.preferences.update({
        // @ts-expect-error testing server Zod rejection on invalid measure literal
        reader: { measure: "999ch" },
      });
    } catch (err) {
      validationErr = err;
    }
    expect(validationErr).toBeInstanceOf(InkadeApiError);
    expect((validationErr as InkadeApiError).status).toBe(400);

    // Scoped token gets its own isolated preference record
    const tokenRes = await ownerClient.tokens.create({
      name: "Scoped Agent Prefs",
      scope: {
        spaceIds: [DEFAULT_SPACE_IDS.daily],
        allowedEntityTypes: ["outline_node"],
        permission: "write",
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const tokenClient = createInkadeClient({ baseUrl, token: tokenRes.rawToken });
    const tokenInitial = await tokenClient.preferences.get();
    expect(tokenInitial.preferences.tasks.viewMode).toBe("list");

    const tokenUpdated = await tokenClient.preferences.update({
      threads: { viewMode: "conflicts" },
    });
    expect(tokenUpdated.preferences.threads.viewMode).toBe("conflicts");

    const ownerStillBoard = await ownerClient.preferences.get();
    expect(ownerStillBoard.preferences.tasks.viewMode).toBe("board");
    expect(ownerStillBoard.preferences.threads.viewMode).toBe("status");
    expect(ownerStillBoard.preferences.layout.showAiShortcuts).toBe(true);

    // R1 showAiShortcuts round-trip and sibling preservation
    const toggledOff = await ownerClient.preferences.update({
      layout: { showAiShortcuts: false },
    });
    expect(toggledOff.preferences.layout.showAiShortcuts).toBe(false);
    expect(toggledOff.preferences.layout.workspaceCanvasWidth).toBe("centered");
    expect(toggledOff.preferences.tasks.viewMode).toBe("board");
    const reread = await ownerClient.preferences.get();
    expect(reread.preferences.layout.showAiShortcuts).toBe(false);
  });

  test("backfills showAiShortcuts=true for legacy stored preference records missing the key", async () => {
    const { baseUrl, instance } = await startTestServer();
    const ownerClient = createInkadeClient({ baseUrl });
    const whoami = await ownerClient.auth.whoami();
    const principalKey =
      whoami.principalKind === "user" ? `user:${whoami.userId}` : `token:${whoami.tokenId}`;
    const legacyJson = JSON.stringify({
      layout: { workspaceCanvasWidth: "centered", sidebarMode: "doc" },
    });
    instance.sqlite
      .query(
        "INSERT INTO user_preferences (workspace_id, principal_key, prefs_json, updated_at) VALUES (?, ?, ?, ?)",
      )
      .run(whoami.workspaceId, principalKey, legacyJson, "2026-01-01T00:00:00.000Z");

    const loaded = await ownerClient.preferences.get();
    expect(loaded.preferences.layout.workspaceCanvasWidth).toBe("centered");
    expect(loaded.preferences.layout.sidebarMode).toBe("doc");
    expect(loaded.preferences.layout.showAiShortcuts).toBe(true);
  });
});

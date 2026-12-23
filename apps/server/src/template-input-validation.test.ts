import { afterEach, describe, expect, test } from "bun:test";
import { cleanupAllTestServers, startTestServer } from "./test/harness.ts";

afterEach(async () => {
  await cleanupAllTestServers();
});

/**
 * Malformed template input is a caller problem, never a server fault: the apply path must answer
 * with a 2xx/4xx outcome and must never surface `500 INTERNAL_ERROR` (previously any renderer or
 * outline-op-builder failure bubbled up as an unhandled 5xx).
 */
describe("template input hardening", () => {
  test("malformed template bodies never produce a 5xx on create or apply", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-template-input-" });
    const post = async (
      path: string,
      body: unknown,
    ): Promise<{ readonly status: number; readonly text: string }> => {
      const response = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: response.status, text: await response.text() };
    };

    const deepNesting = Array.from(
      { length: 400 },
      (_, index) => `${"  ".repeat(index)}- nested item ${index}`,
    ).join("\n");
    const malformedBodies: ReadonlyArray<{
      readonly label: string;
      readonly kind: "article" | "outline" | "clip";
      readonly contentMarkdown: string;
      readonly variables?: Record<string, unknown>;
    }> = [
      {
        label: "unbalanced interpolation braces",
        kind: "article",
        contentMarkdown: "{{ unclosed {{ nested }} }} {{ }}",
      },
      {
        label: "prototype-ish interpolation keys",
        kind: "article",
        contentMarkdown: "{{ constructor }} {{ __proto__ }} {{ title.__proto__.x }}",
      },
      {
        label: "deeply nested outline markdown",
        kind: "outline",
        contentMarkdown: deepNesting,
      },
      {
        label: "outline markdown with control characters",
        kind: "outline",
        contentMarkdown: "- item\u0001\n\t- tab item\n- {{ date }}",
      },
      {
        label: "extremely long single line",
        kind: "article",
        contentMarkdown: `# ${"x".repeat(50_000)}`,
      },
    ];

    for (const malformed of malformedBodies) {
      const created = await post("/api/v1/templates", {
        name: `malformed-${malformed.label}`,
        kind: malformed.kind,
        contentMarkdown: malformed.contentMarkdown,
      });
      expect({ label: malformed.label, status: created.status }).not.toEqual({
        label: malformed.label,
        status: 500,
      });
      if (created.status >= 400) {
        const parsed = JSON.parse(created.text) as { readonly error?: { readonly code?: string } };
        expect({ label: malformed.label, code: parsed.error?.code }).toEqual({
          label: malformed.label,
          code: "VALIDATION_ERROR",
        });
        continue;
      }

      const templateId = (
        JSON.parse(created.text) as { readonly template?: { readonly id: string } }
      ).template?.id;
      expect(templateId).toBeDefined();
      const applied = await post(`/api/v1/templates/${templateId}/apply`, {
        ...(malformed.variables ?? {}),
        dailyDate: "2026-05-05",
      });
      expect({ label: malformed.label, status: applied.status }).not.toEqual({
        label: malformed.label,
        status: 500,
      });
      if (applied.status >= 400) {
        const parsed = JSON.parse(applied.text) as { readonly error?: { readonly code?: string } };
        expect({ label: malformed.label, code: parsed.error?.code }).toEqual({
          label: malformed.label,
          code: "VALIDATION_ERROR",
        });
      }
    }
  });

  test("template and saved-view create/update/delete routes emit sync.poke matching sync_changelog writes", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-spaces-poke-" });
    const pokes: string[] = [];
    const unsubscribe = instance.sseHub.onPublish((event) => {
      if (event.type === "sync.poke") {
        pokes.push(event.payload.reason ?? "poke");
      }
    });
    try {
      const createViewRes = await fetch(`${baseUrl}/api/v1/saved-views`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Sync Poke View", filter: {} }),
      });
      expect(createViewRes.status).toBe(201);
      const { savedView } = (await createViewRes.json()) as { readonly savedView: { readonly id: string } };

      const patchViewRes = await fetch(`${baseUrl}/api/v1/saved-views/${savedView.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Sync Poke View Renamed" }),
      });
      expect(patchViewRes.status).toBe(200);

      const delViewRes = await fetch(`${baseUrl}/api/v1/saved-views/${savedView.id}`, {
        method: "DELETE",
      });
      expect(delViewRes.status).toBe(200);

      const createTplRes = await fetch(`${baseUrl}/api/v1/templates`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Sync Poke Tpl", kind: "article", contentMarkdown: "# Hello" }),
      });
      expect(createTplRes.status).toBe(201);
      const { template } = (await createTplRes.json()) as { readonly template: { readonly id: string } };

      const patchTplRes = await fetch(`${baseUrl}/api/v1/templates/${template.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Sync Poke Tpl Updated" }),
      });
      expect(patchTplRes.status).toBe(200);

      const delTplRes = await fetch(`${baseUrl}/api/v1/templates/${template.id}`, {
        method: "DELETE",
      });
      expect(delTplRes.status).toBe(200);

      const deadline = Date.now() + 2_000;
      while (pokes.length < 6 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(pokes.length).toBeGreaterThanOrEqual(6);
    } finally {
      unsubscribe();
    }
  });

  test("POST /api/v1/spaces enforces idempotency replay (201 vs 200), payload conflict (409), and missing-key creation", async () => {
    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-spaces-idem-",
      inMemory: true,
    });
    const postSpace = (body: unknown, key?: string) =>
      fetch(`${baseUrl}/api/v1/spaces`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(key !== undefined ? { "Idempotency-Key": key } : {}),
        },
        body: JSON.stringify(body),
      });

    // Without Idempotency-Key: always creates (201).
    const noKey1 = await postSpace({ name: "NoKey Space 1", slug: "nokey-space-1" });
    const noKey2 = await postSpace({ name: "NoKey Space 2", slug: "nokey-space-2" });
    expect(noKey1.status).toBe(201);
    expect(noKey2.status).toBe(201);
    const id1 = ((await noKey1.json()) as { space: { id: string } }).space.id;
    const id2 = ((await noKey2.json()) as { space: { id: string } }).space.id;
    expect(id1).not.toBe(id2);

    // With Idempotency-Key: first call 201, replay 200 with same space id, mismatched payload 409.
    const body = { name: "Idempotent Space", slug: "idem-space-1" };
    const first = await postSpace(body, "space-idem-key-1");
    expect(first.status).toBe(201);
    const firstSpace = ((await first.json()) as { space: { id: string } }).space;

    const replay = await postSpace(body, "space-idem-key-1");
    expect(replay.status).toBe(200);
    const replaySpace = ((await replay.json()) as { space: { id: string } }).space;
    expect(replaySpace.id).toBe(firstSpace.id);

    const conflict = await postSpace({ name: "Different Space", slug: "idem-space-1" }, "space-idem-key-1");
    expect(conflict.status).toBe(409);

    // Missing resourceId in stored idempotency row returns null replay -> 409 resource unavailable.
    instance.sqlite.run(
      "UPDATE idempotency_keys SET resource_id = NULL WHERE key = ?",
      ["space-idem-key-1"],
    );
    const nullResourceReplay = await postSpace(body, "space-idem-key-1");
    expect(nullResourceReplay.status).toBe(409);

    // Deleted target space behind a stored resource_id returns null replay -> 409 resource unavailable.
    const body2 = { name: "Idempotent Space 2", slug: "idem-space-2" };
    const first2 = await postSpace(body2, "space-idem-key-2");
    expect(first2.status).toBe(201);
    const first2Id = ((await first2.json()) as { space: { id: string } }).space.id;
    instance.sqlite.run("DELETE FROM spaces WHERE id = ?", [first2Id]);
    const deletedReplay = await postSpace(body2, "space-idem-key-2");
    expect(deletedReplay.status).toBe(409);
  });
});

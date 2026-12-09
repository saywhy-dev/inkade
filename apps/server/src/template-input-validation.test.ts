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
});

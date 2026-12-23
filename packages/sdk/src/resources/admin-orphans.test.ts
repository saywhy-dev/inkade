import { describe, expect, test } from "bun:test";
import { asAttachmentId } from "@inkade/core";
import { createInkadeClient } from "../client.ts";
import { jsonResponse } from "../test-helpers/index.ts";

interface CapturedRequest {
  readonly url: string;
  readonly method: string;
  readonly body: string;
}

describe("SDK attachments resource: orphan preview scope and honest cleanup receipt (P1-15)", () => {
  test("list({ orphanOnly: true }) sends the Zod-coercible boolean and cleanupOrphans sends the previewed ids", async () => {
    const claimedId = asAttachmentId("att_p115_claimed");
    const requests: CapturedRequest[] = [];
    const client = createInkadeClient({
      baseUrl: "http://localhost:3456",
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        requests.push({
          url,
          method: init?.method ?? "GET",
          body: typeof init?.body === "string" ? init.body : "",
        });
        if (url.includes("/api/v1/attachments/cleanup-orphans")) {
          return Promise.resolve(
            jsonResponse({
              deletedCount: 0,
              freedBytes: 0,
              deletedIds: [],
              skippedCount: 1,
              skippedIds: [claimedId],
            }),
          );
        }
        return Promise.resolve(jsonResponse({ attachments: [] }));
      },
    });

    expect(await client.attachments.list({ orphanOnly: true })).toEqual([]);
    expect(requests[0]?.url).toBe("http://localhost:3456/api/v1/attachments?orphanOnly=true");

    const receipt = await client.attachments.cleanupOrphans([claimedId]);
    expect(requests[1]?.method).toBe("POST");
    expect(JSON.parse(requests[1]?.body ?? "{}")).toEqual({ attachmentIds: [claimedId] });
    expect(receipt).toEqual({
      deletedCount: 0,
      freedBytes: 0,
      deletedIds: [],
      skippedCount: 1,
      skippedIds: [claimedId],
    });
  });
});

import { describe, expect, test } from "bun:test";
import { asAttachmentId } from "@inkade/core";
import { buildCaptureBindRetryItem } from "./capture-retry-state.ts";

describe("capture-retry-state bind retry", () => {
  test("invokes onFailed when retryBind returns false or rejects so retry card stays recoverable", async () => {
    const attachments = [
      {
        attachmentId: asAttachmentId("att_retry_1"),
        filename: "photo.jpg",
        mimeType: "image/jpeg",
        downloadUrl: "/api/v1/attachments/att_retry_1/download",
      },
    ];
    let succeeded = 0;
    let failed = 0;

    const itemFalse = buildCaptureBindRetryItem({
      isOnline: true,
      attachments,
      retryBind: () => Promise.resolve(false),
      onSucceeded: () => {
        succeeded += 1;
      },
      onFailed: () => {
        failed += 1;
      },
    });
    itemFalse.retry();
    await Promise.resolve();
    await Promise.resolve();
    expect(succeeded).toBe(0);
    expect(failed).toBe(1);

    const itemReject = buildCaptureBindRetryItem({
      isOnline: true,
      attachments,
      retryBind: () => Promise.reject(new Error("500")),
      onSucceeded: () => {
        succeeded += 1;
      },
      onFailed: () => {
        failed += 1;
      },
    });
    itemReject.retry();
    await Promise.resolve();
    await Promise.resolve();
    expect(succeeded).toBe(0);
    expect(failed).toBe(2);
  });
});

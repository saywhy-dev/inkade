import { beforeAll, describe, expect, test } from "bun:test";
import type { WorkspaceDataAdapter } from "@inkade/client-runtime";
import { asAttachmentId } from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import type { InkadeOfflineShellNativeModule } from "../../modules/inkade-offline-shell/index.ts";
import type { LocalVaultSession } from "../api/local-vault-session.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";

let prepareStagedShareAttachmentForSubmit: typeof import("./staged-share-attachment.ts").prepareStagedShareAttachmentForSubmit;
let applyStagedShareAttachmentToForm: typeof import("./staged-share-attachment.ts").applyStagedShareAttachmentToForm;

beforeAll(async () => {
  await ensureRnModuleMocks();
  prepareStagedShareAttachmentForSubmit = (await import("./staged-share-attachment.ts"))
    .prepareStagedShareAttachmentForSubmit;
  applyStagedShareAttachmentToForm = (await import("./staged-share-attachment.ts"))
    .applyStagedShareAttachmentToForm;
});

const noopT = ((key: string) => key) as Parameters<
  typeof import("./staged-share-attachment.ts").prepareStagedShareAttachmentForSubmit
>[0]["t"];

const localAdapter = { mode: "local_only" } as WorkspaceDataAdapter;
const connectedAdapter = { mode: "connected" } as WorkspaceDataAdapter;

describe("prepareStagedShareAttachmentForSubmit (S6.1)", () => {
  test("uploads Android content:// attachment online and returns markdown + bind descriptor", async () => {
    const uploadedRequests: Array<{ readonly uri: string; readonly mimeType: string; readonly filename: string }> = [];
    const client = {
      getConnectionConfig: () => ({
        baseUrl: "https://notes.example.com",
        token: "tok_test",
        workspaceId: "ws_1",
      }),
      attachments: {
        upload: () => Promise.reject(new Error("unexpected sdk upload")),
      },
    } as unknown as InkadeClient;

    const toasts: string[] = [];
    const result = await prepareStagedShareAttachmentForSubmit({
      shareHandle: "shr_1234567890abcdef",
      attachment: {
        uri: "content://media/external/images/42",
        mimeType: "image/png",
        name: "whiteboard.png",
      },
      adapter: connectedAdapter,
      localVaultSession: null,
      client,
      isOnline: true,
      showToast: (item) => {
        toasts.push(item.message);
        return "t_1";
      },
      t: noopT,
      uploadFileUri: (req) => {
        uploadedRequests.push({ uri: req.uri, mimeType: req.mimeType, filename: req.filename });
        return Promise.resolve({
          status: 201,
          body: JSON.stringify({
            attachment: { id: asAttachmentId("att_uploaded_1") },
            downloadUrl: "/api/v1/attachments/att_uploaded_1/download",
          }),
        });
      },
    });

    expect(result.ok).toBe(true);
    expect(uploadedRequests).toEqual([
      {
        uri: "content://media/external/images/42",
        mimeType: "image/png",
        filename: "whiteboard.png",
      },
    ]);
    expect(result.attachment?.attachmentId).toBe(asAttachmentId("att_uploaded_1"));
    expect(result.markdown).toBe("![whiteboard.png](/api/v1/attachments/att_uploaded_1/download)");
    expect(toasts).toHaveLength(0);
  });

  test("persists iOS App Group basename attachment into local_only vault sidecar", async () => {
    const stored: Array<{ filename: string; mimeType: string; size: number }> = [];
    const localVaultSession = {
      blobs: {
        putBlob: (input: { attachmentId: string; filename: string; mimeType: string; bytes: Uint8Array }) => {
          stored.push({ filename: input.filename, mimeType: input.mimeType, size: input.bytes.byteLength });
          return Promise.resolve({ attachmentId: input.attachmentId });
        },
      },
    } as unknown as LocalVaultSession;

    const nativeMock: InkadeOfflineShellNativeModule = {
      hasBundledWebDist: () => Promise.resolve(false),
      configure: () => Promise.resolve(),
      readStagedShareAttachmentBase64: () => Promise.resolve("aGVsbG8="),
    };

    const result = await prepareStagedShareAttachmentForSubmit({
      shareHandle: "shr_abcdef0123456789",
      attachment: {
        uri: "shr_abcdef0123456789_img.jpg",
        mimeType: "image/jpeg",
        name: "photo.jpg",
      },
      adapter: localAdapter,
      localVaultSession,
      client: null,
      isOnline: false,
      showToast: () => "t_1",
      t: noopT,
      nativeModuleOverride: nativeMock,
    });

    expect(result.ok).toBe(true);
    expect(stored).toEqual([{ filename: "photo.jpg", mimeType: "image/jpeg", size: 5 }]);
    expect(result.attachment?.downloadUrl.startsWith("local-att://")).toBe(true);
    expect(result.markdown).toContain("![photo.jpg](local-att://");
  });

  test("returns ok=false when upload fails so share handle stays unconsumed for retry", async () => {
    const toasts: string[] = [];
    const client = {
      getConnectionConfig: () => ({
        baseUrl: "https://notes.example.com",
        token: "tok_test",
      }),
    } as unknown as InkadeClient;

    const result = await prepareStagedShareAttachmentForSubmit({
      shareHandle: "shr_fail000011112222",
      attachment: {
        uri: "content://media/external/files/9",
        mimeType: "application/pdf",
        name: "report.pdf",
      },
      adapter: connectedAdapter,
      localVaultSession: null,
      client,
      isOnline: true,
      showToast: (item) => {
        toasts.push(item.message);
        return "t_1";
      },
      t: noopT,
      uploadFileUri: () => Promise.resolve({ status: 500, body: "boom" }),
    });

    expect(result.ok).toBe(false);
    expect(toasts).toEqual(["mobile.capture.mediaFileFailed"]);
  });

  test("H2: generates collision-free CSPRNG attachment ids within the same millisecond", async () => {
    const localVaultSession = {
      blobs: {
        putBlob: (input: { attachmentId: string }) => Promise.resolve({ attachmentId: input.attachmentId }),
      },
    } as unknown as LocalVaultSession;
    const nativeMock: InkadeOfflineShellNativeModule = {
      hasBundledWebDist: () => Promise.resolve(false),
      configure: () => Promise.resolve(),
      readStagedShareAttachmentBase64: () => Promise.resolve("aGVsbG8="),
    };
    const originalNow = Date.now;
    Date.now = () => 1_700_000_000_000;
    try {
      const ids = new Set<string>();
      for (let i = 0; i < 25; i += 1) {
        const result = await prepareStagedShareAttachmentForSubmit({
          shareHandle: "shr_abcdef0123456789",
          attachment: {
            uri: "shr_abcdef0123456789_img.jpg",
            mimeType: "image/jpeg",
            name: "photo.jpg",
          },
          adapter: localAdapter,
          localVaultSession,
          client: null,
          isOnline: false,
          showToast: () => "t_1",
          t: noopT,
          nativeModuleOverride: nativeMock,
        });
        expect(result.ok).toBe(true);
        const attachmentId = result.attachment?.attachmentId ?? "";
        expect(attachmentId.startsWith("att_")).toBe(true);
        expect(attachmentId.includes("_share_")).toBe(false);
        ids.add(attachmentId);
      }
      expect(ids.size).toBe(25);
    } finally {
      Date.now = originalNow;
    }
  });

  test("M3: applyStagedShareAttachmentToForm only requires form.content", async () => {
    const result = await applyStagedShareAttachmentToForm({
      activeShareHandle: undefined,
      stagedShareAttachment: null,
      form: { content: "  hello  " },
      pendingAttachments: [],
      adapter: localAdapter,
      localVaultSession: null,
      client: null,
      isOnline: false,
      showToast: () => "t_1",
      t: noopT,
      onAttachmentsUpdated: () => undefined,
      onContentUpdated: () => undefined,
      onClearStagedAttachment: () => undefined,
    });
    expect(result).toEqual({ ok: true, content: "hello", attachments: [] });
  });
});

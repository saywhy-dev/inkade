import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { asAttachmentId } from "@inkade/core";
import { t as inkadeT } from "@inkade/i18n";
import { createLocalVaultSession } from "../api/local-vault-session.ts";
import { readLocalVaultDailyOutline, readLocalVaultTasks } from "../shell/local-vault-queries.ts";
import type { LocalVaultFileSystem } from "../storage/local-vault-blobs.ts";
import { createLocalVaultId } from "../storage/local-vault-id.ts";
import { resetLocalVaultHandleCacheForTesting } from "../storage/local-vault-store.ts";
import {
  ensureRnModuleMocks,
  installExpoSqliteMock,
  resetMockSqliteDbs,
} from "../test-utils/rn-module-mocks.ts";
import { MAX_CAPTURE_MEDIA_BYTES } from "./native-media-adapter.ts";

let appendLocalVaultDailyNote: typeof import("./local-vault-capture.ts").appendLocalVaultDailyNote;
let handleLocalVaultCaptureSubmit: typeof import("./local-vault-capture.ts").handleLocalVaultCaptureSubmit;
let pickLocalVaultMediaAttachment: typeof import("./local-vault-capture.ts").pickLocalVaultMediaAttachment;
let runLocalVaultCaptureSubmit: typeof import("./local-vault-capture.ts").runLocalVaultCaptureSubmit;

function createMemoryFs(): LocalVaultFileSystem {
  const files = new Map<string, Uint8Array>();
  return {
    ensureDir: () => Promise.resolve(),
    writeBytes: (rel, bytes) => {
      files.set(rel, bytes.slice());
      return Promise.resolve();
    },
    readBytes: (rel) => Promise.resolve(files.get(rel)?.slice() ?? null),
    getSize: (rel) => Promise.resolve(files.get(rel)?.byteLength ?? null),
    exists: (rel) => Promise.resolve(files.has(rel)),
    rename: (from, to) => {
      const hit = files.get(from);
      if (!hit) return Promise.reject(new Error(`ENOENT: ${from}`));
      files.set(to, hit);
      files.delete(from);
      return Promise.resolve();
    },
    deleteFile: (rel) => {
      files.delete(rel);
      return Promise.resolve();
    },
    listFiles: () => Promise.resolve([]),
  };
}

describe("local-vault-capture regressions (L6-P1-3, L6-P2-8/9, L6-P3-28/29/38)", () => {
  beforeAll(async () => {
    await ensureRnModuleMocks();
    ({
      appendLocalVaultDailyNote,
      handleLocalVaultCaptureSubmit,
      pickLocalVaultMediaAttachment,
      runLocalVaultCaptureSubmit,
    } = await import("./local-vault-capture.ts"));
  });

  beforeEach(() => {
    installExpoSqliteMock();
    resetMockSqliteDbs();
    resetLocalVaultHandleCacheForTesting();
  });

  afterEach(() => {
    resetLocalVaultHandleCacheForTesting();
    resetMockSqliteDbs();
  });

  test("binds pending attachments to captured tasks with monotonic fractional orderKeys and supports pure-title tasks (L6-P1-3, L6-P3-29)", async () => {
    const session = await createLocalVaultSession({
      vaultId: createLocalVaultId(),
      blobFs: createMemoryFs(),
    });
    try {
      const savedBlob = await session.blobs.putBlob({
        attachmentId: "att_task_1",
        filename: "spec.txt",
        mimeType: "text/plain",
        bytes: new TextEncoder().encode("task attachment"),
      });
      const toasts: string[] = [];
      await handleLocalVaultCaptureSubmit({
        session,
        form: {
          mode: "task",
          target: "inbox",
          title: "Title-only task",
          url: "",
          content: "",
          tagsRaw: "work",
        },
        tagsRaw: "work",
        selectedSpaceId: null,
        pendingAttachments: [
          {
            attachmentId: asAttachmentId(savedBlob.attachmentId),
            filename: "spec.txt",
            mimeType: "text/plain",
            downloadUrl: `local-att://${savedBlob.attachmentId}`,
          },
        ],
        clipUrlMode: false,
        hapticsEnabled: false,
        showToast: (toast) => {
          toasts.push(toast.message);
          return "id";
        },
        t: inkadeT,
        onOpenConnect: () => undefined,
        onGuardClip: () => true,
        onDone: () => undefined,
        formatError: (err) => String(err),
      });

      const tasks = await readLocalVaultTasks(session.observedReplicaStore);
      expect(tasks).toHaveLength(1);
      expect(tasks[0]?.title).toBe("Title-only task");
      const boundBlob = await session.blobs.getBlobRecord("att_task_1");
      expect(boundBlob?.entityType).toBe("task");
      expect(boundBlob?.documentId).toBe(tasks[0]?.id ?? null);

      await runLocalVaultCaptureSubmit({
        session,
        form: {
          mode: "task",
          target: "inbox",
          title: "Second task",
          url: "",
          content: "",
          tagsRaw: "",
        },
        cleanContent: "",
        tags: [],
        selectedSpaceId: tasks[0]?.spaceId,
        hapticsEnabled: false,
        showToast: () => "id",
        t: inkadeT,
      });
      const afterTwo = await readLocalVaultTasks(session.observedReplicaStore);
      expect(afterTwo).toHaveLength(2);
      expect(afterTwo[1]!.orderKey > afterTwo[0]!.orderKey).toBe(true);
    } finally {
      await session.dispose();
    }
  });

  test("serializes concurrent appendLocalVaultDailyNote calls with distinct monotonic orderKeys (L6-P2-8)", async () => {
    const session = await createLocalVaultSession({
      vaultId: createLocalVaultId(),
      blobFs: createMemoryFs(),
    });
    try {
      await Promise.all([
        appendLocalVaultDailyNote({ session, date: "2026-12-23", contentMarkdown: "First", defaultSpaceName: "Inbox" }),
        appendLocalVaultDailyNote({ session, date: "2026-12-23", contentMarkdown: "Second", defaultSpaceName: "Inbox" }),
        appendLocalVaultDailyNote({ session, date: "2026-12-23", contentMarkdown: "Third", defaultSpaceName: "Inbox" }),
      ]);
      const daily = await readLocalVaultDailyOutline(session.observedReplicaStore, "2026-12-23");
      expect(daily?.nodes).toHaveLength(3);
      expect(new Set(daily?.nodes.map((node) => node.orderKey)).size).toBe(3);
    } finally {
      await session.dispose();
    }
  });

  test("isolates onDone errors from persistence catch, guards cleanup errors, rejects oversized Blobs, and hides native error paths (L6-P2-9, L6-P3-28, L6-P3-38)", async () => {
    const session = await createLocalVaultSession({
      vaultId: createLocalVaultId(),
      blobFs: createMemoryFs(),
    });
    try {
      const errorToasts: string[] = [];
      let onDoneError: unknown = null;
      try {
        await handleLocalVaultCaptureSubmit({
          session,
          form: { mode: "note", target: "inbox", title: "Note", url: "", content: "Body", tagsRaw: "" },
          tagsRaw: "",
          selectedSpaceId: null,
          clipUrlMode: false,
          hapticsEnabled: false,
          showToast: (toast) => {
            if (toast.tone === "error") errorToasts.push(toast.message);
            return "id";
          },
          t: inkadeT,
          onOpenConnect: () => undefined,
          onGuardClip: () => true,
          onDone: () => {
            throw new Error("UI navigation failed");
          },
          formatError: (err) => String(err),
        });
      } catch (err) {
        onDoneError = err;
      }
      expect(onDoneError).toBeInstanceOf(Error);
      expect(errorToasts).toHaveLength(0);

      const okRes = await pickLocalVaultMediaAttachment({
        kind: "photo",
        adapter: {
          isAvailable: true,
          pickPhoto: () =>
            Promise.resolve({
              filename: "ok.jpg",
              mimeType: "image/jpeg",
              uri: "file:///tmp/ok.jpg",
              byteSize: 4,
              data: new Uint8Array([1, 2, 3, 4]),
              cleanup: () => Promise.reject(new Error("cleanup failed")),
            }),
        },
        session,
        showToast: () => "id",
        t: inkadeT,
      });
      expect(okRes.ok).toBe(true);

      const photoToasts: string[] = [];
      const oversizedBlobRes = await pickLocalVaultMediaAttachment({
        kind: "photo",
        adapter: {
          isAvailable: true,
          pickPhoto: () =>
            Promise.resolve({
              filename: "huge.jpg",
              mimeType: "image/jpeg",
              uri: "file:///tmp/huge.jpg",
              byteSize: 10,
              data: new Blob([new Uint8Array(MAX_CAPTURE_MEDIA_BYTES + 1)]),
            }),
        },
        session,
        showToast: (toast) => {
          photoToasts.push(toast.message);
          return "id";
        },
        t: inkadeT,
      });
      expect(oversizedBlobRes.ok).toBe(false);
      expect(photoToasts[0]).toContain(inkadeT("mobile.capture.mediaPhotoFailed"));
      expect(photoToasts[0]).not.toContain("Recording");

      const pathToasts: string[] = [];
      await pickLocalVaultMediaAttachment({
        kind: "file",
        adapter: {
          isAvailable: true,
          pickFile: () => Promise.reject(new Error("EACCES /private/var/mobile/secret.txt")),
        },
        session,
        showToast: (toast) => {
          pathToasts.push(toast.message);
          return "id";
        },
        t: inkadeT,
      });
      expect(pathToasts[0]).toBe(inkadeT("mobile.capture.mediaFileFailed"));
      expect(pathToasts[0]).not.toContain("/private/var");
    } finally {
      await session.dispose();
    }
  });
});

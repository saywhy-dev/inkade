import {
  asWorkspaceId,
  createClientDeterministicId,
  ID_PREFIXES,
  type AttachmentId,
  type EntityAttachmentRecord,
  type EntityRef,
  type SpaceId,
} from "@inkade/core";
import { inkadeQueryKeys, type InkadeClient } from "@inkade/sdk";
import type { SyncEngine } from "@inkade/sync-engine";
import type { QueryClient } from "@tanstack/react-query";

export interface ReadyComposerAttachment {
  readonly localId: string;
  readonly attachmentId: AttachmentId;
  readonly filename: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly downloadUrl: string;
  readonly insertedInline: boolean;
}

const IMAGE_EXT_PATTERN = /\.(png|jpe?g|gif|webp|avif)$/i;

export function isImageAttachment(mimeType: string, filename: string): boolean {
  const lowerMime = mimeType.toLowerCase();
  return lowerMime.startsWith("image/") || IMAGE_EXT_PATTERN.test(filename.toLowerCase());
}

export function isPdfAttachment(mimeType: string, filename: string): boolean {
  const normalizedMime = mimeType.toLowerCase().split(";")[0]?.trim() ?? "";
  return normalizedMime === "application/pdf" || filename.toLowerCase().endsWith(".pdf");
}

export function formatAttachmentMarkdownLink(params: {
  readonly filename: string;
  readonly downloadUrl: string;
  readonly mimeType: string;
}): string {
  const cleanLabel = params.filename.replace(/[[\]]/g, "").trim() || "attachment";
  const prefix = isImageAttachment(params.mimeType, params.filename) ? "!" : "";
  return `${prefix}[${cleanLabel}](${params.downloadUrl})`;
}

export function formatUninsertedAttachmentLinks(
  attachments: readonly ReadyComposerAttachment[],
): string {
  return attachments
    .filter((att) => !att.insertedInline)
    .map((att) =>
      formatAttachmentMarkdownLink({
        filename: att.filename,
        downloadUrl: att.downloadUrl,
        mimeType: att.mimeType,
      }),
    )
    .join(" ");
}

export async function bindQuickCaptureAttachments(
  client: Pick<InkadeClient, "entityAttachments">,
  target: EntityRef,
  attachments: readonly ReadyComposerAttachment[],
  options?: {
    readonly syncEngine?: SyncEngine | null | undefined;
    readonly queryClient?: QueryClient | undefined;
    readonly spaceId?: SpaceId | undefined;
  },
): Promise<number> {
  if (attachments.length === 0) return 0;
  const syncEngine = options?.syncEngine ?? null;
  const queryClient = options?.queryClient;
  const key = inkadeQueryKeys.entityAttachments({
    entityType: target.entityType,
    entityId: target.entityId,
  });
  if (syncEngine) {
    let failures = 0;
    const nowIso = new Date().toISOString();
    const optimistic: EntityAttachmentRecord[] = [];
    for (const att of attachments) {
      const entityAttachmentId = createClientDeterministicId(ID_PREFIXES.entityAttachment);
      try {
        await syncEngine.enqueueMutation({
          kind: "attachment.bind_entity",
          entityId: entityAttachmentId,
          attachmentId: att.attachmentId,
          targetType: target.entityType,
          targetId: target.entityId,
          role: "inline",
        });
        optimistic.push({
          id: entityAttachmentId,
          workspaceId: asWorkspaceId("ws_default"),
          spaceId: options?.spaceId ?? (asWorkspaceId("spc_inbox") as unknown as SpaceId),
          entityType: target.entityType,
          entityId: target.entityId,
          attachmentId: att.attachmentId,
          role: "inline",
          createdAt: nowIso,
          deletedAt: null,
        });
      } catch (err) {
        failures += 1;
        console.warn("[quick-capture] local-first attachment bind enqueue failed", err);
      }
    }
    if (queryClient && optimistic.length > 0) {
      queryClient.setQueryData<readonly EntityAttachmentRecord[]>(key, (prev) => {
        const list = prev ?? [];
        const ids = new Set(list.map((item) => item.id));
        return [...list, ...optimistic.filter((item) => !ids.has(item.id))];
      });
    }
    void syncEngine
      .syncNow()
      .then(() => {
        if (queryClient) void queryClient.invalidateQueries({ queryKey: key });
      })
      .catch(() => undefined);
    return failures;
  }
  const results = await Promise.allSettled(
    attachments.map((att) =>
      client.entityAttachments.bind(att.attachmentId, {
        entityType: target.entityType,
        entityId: target.entityId,
        role: "inline",
      }),
    ),
  );
  const failures = results.filter((res) => {
    if (res.status === "rejected") {
      console.warn("[quick-capture] attachment bind failed", res.reason);
      return true;
    }
    return false;
  }).length;
  if (queryClient) await queryClient.invalidateQueries({ queryKey: key });
  return failures;
}

import type { EntityRef, SpaceId } from "@inkade/core";
import { isInkadeApiError } from "@inkade/sdk";
import type {
  AttachmentBindFailure,
  AttachmentBindOutcome,
  ReadyComposerAttachment,
} from "./attachment-binding.ts";

/**
 * A failed binding that still owns its local original, so the capture drawer can offer a
 * one-click "re-upload & bind" recovery without creating a second document (P0-06).
 */
export interface RecoverableAttachmentBinding extends ReadyComposerAttachment {
  readonly requiresReupload: boolean;
}

export interface AttachmentRecoveryInput {
  readonly failures: readonly RecoverableAttachmentBinding[];
  readonly target: EntityRef;
  readonly spaceId?: SpaceId | undefined;
  /** Local `File` for a composer attachment; `null` once the original is gone. */
  readonly getOriginalFile: (localId: string) => File | null;
  readonly upload: (file: File, localId: string) => Promise<ReadyComposerAttachment>;
  readonly bind: (
    attachments: readonly ReadyComposerAttachment[],
    target: EntityRef,
    spaceId?: SpaceId,
  ) => Promise<AttachmentBindOutcome>;
}

export interface AttachmentRecoveryResult {
  /** `recovered`: every attachment is bound. `partial`: some bound. `unrecoverable`: none bound. */
  readonly status: "recovered" | "partial" | "unrecoverable";
  readonly reboundLocalIds: readonly string[];
  /** Failures that are still unresolved after this attempt (safe to retry again). */
  readonly failures: readonly AttachmentBindFailure[];
  /** Attachments whose local original is gone and whose server copy was reclaimed. */
  readonly missingOriginalLocalIds: readonly string[];
  /** Freshly uploaded replacements, so the caller can refresh its composer tray items. */
  readonly reuploaded: readonly ReadyComposerAttachment[];
}

/**
 * Retries failed attachment bindings without re-creating the capture document.
 *
 * A transport-level failure retries the existing attachment id first (cheap, no duplicate bytes);
 * a reclaimed/expired draft lease re-uploads the retained local original and binds the new id. The
 * document is never touched here, so recovery can never duplicate the committed body.
 */
export async function reuploadAndRebindAttachments(
  input: AttachmentRecoveryInput,
): Promise<AttachmentRecoveryResult> {
  if (input.failures.length === 0) {
    return { status: "recovered", reboundLocalIds: [], failures: [], missingOriginalLocalIds: [], reuploaded: [] };
  }

  const existing: ReadyComposerAttachment[] = [];
  const reuploaded: ReadyComposerAttachment[] = [];
  const missingOriginalLocalIds: string[] = [];
  const uploadFailures: AttachmentBindFailure[] = [];

  for (const failure of input.failures) {
    if (!failure.requiresReupload) {
      existing.push(failure);
      continue;
    }
    const file = input.getOriginalFile(failure.localId);
    if (!file) {
      missingOriginalLocalIds.push(failure.localId);
      continue;
    }
    try {
      reuploaded.push(await input.upload(file, failure.localId));
    } catch (err) {
      uploadFailures.push({
        localId: failure.localId,
        attachmentId: failure.attachmentId,
        code: isInkadeApiError(err)
          ? err.code
          : err instanceof Error && err.name
            ? err.name
            : "UPLOAD_FAILED",
        message: err instanceof Error ? err.message : String(err),
        requiresReupload: true,
      });
    }
  }

  const pending = [...existing, ...reuploaded];
  const outcome =
    pending.length > 0
      ? await input.bind(pending, input.target, input.spaceId)
      : { boundLocalIds: [], failures: [] };

  const failures = [...outcome.failures, ...uploadFailures];
  const reboundLocalIds = outcome.boundLocalIds;
  if (reboundLocalIds.length === 0) {
    return { status: "unrecoverable", reboundLocalIds, failures, missingOriginalLocalIds, reuploaded };
  }
  if (failures.length === 0 && missingOriginalLocalIds.length === 0) {
    return { status: "recovered", reboundLocalIds, failures, missingOriginalLocalIds, reuploaded };
  }
  return { status: "partial", reboundLocalIds, failures, missingOriginalLocalIds, reuploaded };
}

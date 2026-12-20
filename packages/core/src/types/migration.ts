import { z } from "zod";
import { documentIdSchema, type DocumentId, type WorkspaceId } from "../ids.ts";
import { defineLiteralSet } from "../domain-literals.ts";

/** The three mutually exclusive outcomes of inspecting a blank-remote migration target. */
export const MIGRATION_TARGET_STATES = /*#__PURE__*/ defineLiteralSet([
  "truly_empty",
  "pristine_seeded_only",
  "has_user_content",
]);
export type MigrationTargetState = (typeof MIGRATION_TARGET_STATES.values)[number];

/** A seed document whose identity and original fingerprint are persisted by the server. */
export interface MigrationPristineSeedDocument {
  readonly documentId: DocumentId;
  readonly seedKey: string;
  readonly seedVersion: number;
  readonly title: string;
}

/**
 * Server-authoritative classification of a remote workspace before `blank_remote` migration.
 * Classification never uses document titles: a user-authored "Welcome" document has no seed
 * identity record and is always reported as user content.
 */
export interface MigrationTargetPreflight {
  readonly workspaceId: WorkspaceId;
  readonly state: MigrationTargetState;
  readonly pristineSeedDocuments: readonly MigrationPristineSeedDocument[];
  readonly userDocumentCount: number;
  readonly userTaskCount: number;
  readonly userProjectCount: number;
}

/** Explicit authorization to delete only seeds that still match their original fingerprints. */
export const purgePristineSeedsRequestSchema = z.object({
  documentIds: z.array(documentIdSchema).min(1).max(500),
});
export interface PurgePristineSeedsRequest {
  readonly documentIds: readonly DocumentId[];
}

export interface PurgePristineSeedsResult {
  readonly purgedDocumentIds: readonly DocumentId[];
}

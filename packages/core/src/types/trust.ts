import { z } from "zod";
import type { ActorType, DocumentKind } from "./common.ts";

export const CONTENT_TRUST_TIERS = [
  "owner_authored",
  "agent_authored",
  "external_clip",
  "external_ingest",
  "collaborator_input",
] as const;

export type ContentTrustTier = (typeof CONTENT_TRUST_TIERS)[number];
export const contentTrustTierSchema = z.enum(CONTENT_TRUST_TIERS);

export interface TrustClassifiableDocument {
  readonly trustTier?: ContentTrustTier | null | undefined;
  readonly kind?: DocumentKind | (string & {}) | undefined;
  readonly sourceUrl?: string | null | undefined;
  readonly sourceMeta?: Record<string, unknown> | null | undefined;
  readonly properties?: Record<string, unknown> | null | undefined;
  readonly lastEditedByType?: ActorType | (string & {}) | null | undefined;
}

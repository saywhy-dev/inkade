import type { OpenEntityType } from "../open-objects/types.ts";
import { z } from "zod";
import type { ActorType, DocumentKind } from "./common.ts";
import { CONTENT_TRUST_TIERS, type ContentTrustTier } from "../domain-constants-pure.ts";

export { CONTENT_TRUST_TIERS, type ContentTrustTier };
export const contentTrustTierSchema = z.enum(CONTENT_TRUST_TIERS.values);

export interface TrustClassifiableEntity {
  readonly trustTier?: ContentTrustTier | null | undefined;
  readonly entityType?: OpenEntityType | undefined;
  readonly kind?: DocumentKind | (string & {}) | undefined;
  readonly sourceUrl?: string | null | undefined;
  readonly sourceMeta?: Record<string, unknown> | null | undefined;
  readonly properties?: Record<string, unknown> | null | undefined;
  readonly lastEditedByType?: ActorType | (string & {}) | null | undefined;
}

export type TrustClassifiableDocument = TrustClassifiableEntity;

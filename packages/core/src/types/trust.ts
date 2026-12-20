import type { OpenEntityType } from "../open-objects/types.ts";
import { z } from "zod";
import type { ActorType, DocumentKind } from "./common.ts";
import { defineLiteralSet } from "../domain-literals.ts";

export const CONTENT_TRUST_TIERS = /*#__PURE__*/ defineLiteralSet([
  "owner_authored",
  "agent_authored",
  "external_clip",
  "external_ingest",
  "collaborator_input",
]);

export type ContentTrustTier = (typeof CONTENT_TRUST_TIERS.values)[number];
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

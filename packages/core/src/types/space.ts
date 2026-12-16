import { z } from "zod";
import {
  documentIdSchema,
  spaceIdSchema,
  type DocumentId,
  type SpaceId,
  type UserId,
  type WorkspaceId,
} from "../ids.ts";
import { documentKindSchema, type DocumentKind } from "./common.ts";
import type { DocumentSummary } from "./document.ts";

export interface Workspace {
  readonly id: WorkspaceId;
  readonly slug: string;
  readonly name: string;
  readonly ownerUserId: UserId;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface Space {
  readonly id: SpaceId;
  readonly workspaceId: WorkspaceId;
  readonly parentId: SpaceId | null;
  readonly slug: string;
  readonly name: string;
  readonly icon?: string | undefined;
  readonly color?: string | undefined;
  readonly defaultKind?: DocumentKind | undefined;
  readonly guidanceDocId?: DocumentId | null | undefined;
  readonly sortOrder: number;
  readonly archivedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * Prototype-chain members that must never be accepted as a space `icon` key: host icon registries look
 * icons up by string, so `constructor` / `__proto__` / `toString` resolve to inherited members instead
 * of an icon and leak `Object` internals into rendering.
 */
export const FORBIDDEN_SPACE_ICON_KEYS = [
  "constructor",
  "__proto__",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
] as const;

const FORBIDDEN_SPACE_ICON_KEY_SET: ReadonlySet<string> = new Set(
  FORBIDDEN_SPACE_ICON_KEYS.map((key) => key.toLowerCase()),
);

export const spaceIconSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((value) => !FORBIDDEN_SPACE_ICON_KEY_SET.has(value.toLowerCase()), {
    message: "Icon must not be a JavaScript prototype property name",
  });

export const createSpaceInputSchema = z.object({
  parentId: spaceIdSchema.nullable().default(null),
  name: z.string().trim().min(1).max(120),
  slug: z.string().trim().min(1).max(120).optional(),
  icon: spaceIconSchema.optional(),
  color: z.string().trim().min(1).max(32).optional(),
  defaultKind: documentKindSchema.optional(),
  guidanceDocId: documentIdSchema.nullable().optional(),
  sortOrder: z.number().int().optional(),
});
export type CreateSpaceInput = z.input<typeof createSpaceInputSchema>;
export type ParsedCreateSpaceInput = z.infer<typeof createSpaceInputSchema>;

export const updateSpaceInputSchema = z.object({
  parentId: spaceIdSchema.nullable().optional(),
  name: z.string().trim().min(1).max(120).optional(),
  slug: z.string().trim().min(1).max(120).optional(),
  icon: spaceIconSchema.nullable().optional(),
  color: z.string().trim().min(1).max(32).nullable().optional(),
  defaultKind: documentKindSchema.nullable().optional(),
  guidanceDocId: documentIdSchema.nullable().optional(),
  sortOrder: z.number().int().optional(),
});
export type UpdateSpaceInput = z.infer<typeof updateSpaceInputSchema>;

export interface SpaceSummaryResponse {
  readonly spaceId: SpaceId;
  /** Total visible documents in this Space and its active descendant Spaces. */
  readonly documentCount: number;
  /** Visible documents directly owned by this Space (excluding descendant Spaces). */
  readonly directDocumentCount?: number | undefined;
  readonly openTaskCount: number;
  readonly completedTaskCount: number;
  readonly activeThreadCount: number;
  readonly waitingThreadCount: number;
  readonly openCommentCount: number;
  readonly pinnedDocuments: readonly DocumentSummary[];
}

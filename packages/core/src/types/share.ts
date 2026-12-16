import { z } from "zod";
import {
  documentIdSchema,
  type DocumentId,
  type ShareLinkId,
  type WorkspaceId,
} from "../ids.ts";
import { isoTimestampSchema, type DocumentKind } from "./common.ts";
import type { OutlineNode } from "./outline.ts";
import type { ViewQueryResponse } from "./property-schema.ts";

export interface ShareLink {
  readonly id: ShareLinkId;
  readonly workspaceId: WorkspaceId;
  readonly documentId: DocumentId;
  readonly token: string;
  readonly expiresAt: string | null;
  readonly revokedAt: string | null;
  readonly createdAt: string;
}

export interface PublicSharedDocument {
  readonly document: {
    readonly id: DocumentId;
    readonly kind: DocumentKind;
    readonly title: string;
    readonly slug: string;
    readonly dailyDate: string | null;
    readonly contentMarkdown: string;
    readonly excerpt: string;
    readonly tags: readonly string[];
    readonly sourceUrl?: string | undefined;
    readonly createdAt: string;
    readonly updatedAt: string;
  };
  readonly nodes?: readonly Pick<
    OutlineNode,
    | "id"
    | "parentNodeId"
    | "orderKey"
    | "contentMarkdown"
    | "contentText"
    | "noteMarkdown"
    | "noteText"
    | "checked"
    | "collapsed"
    | "createdAt"
    | "updatedAt"
  >[];
  readonly shareLink: {
    readonly id: ShareLinkId;
    readonly expiresAt: string | null;
    readonly createdAt: string;
  };
  readonly embeddedViews?: Readonly<Record<string, ViewQueryResponse>> | undefined;
}

export const createShareLinkInputSchema = z.object({
  documentId: documentIdSchema,
  expiresAt: isoTimestampSchema.nullable().optional(),
});
export type CreateShareLinkInput = z.infer<typeof createShareLinkInputSchema>;

"use client";
import type { EffectiveTheme } from "@inkade/core/pure";

import { READER_PAPER_MODES } from "@inkade/core/pure";
import type {
  AdeThreadBinding,
  ArtifactSandboxTicket,
  DocumentArtifactId,
  DocumentId,
  DocumentRecord,
  DocumentStatus,
  ReaderPaperModePref,
  Space,
  SubmitArtifactCommentInput,
  ViewQueryRequestInput,
  ViewQueryResponse,
} from "@inkade/core";
import type { SemanticHue } from "@inkade/ui";
import type React from "react";
import { createContext, useContext } from "react";
import type { DispatchEntityCommentResult } from "./marginalia-helpers.ts";
import type { TaskEmbedSummary } from "./task-embed-types.ts";

export type TagColorResolver = (tag: string) => SemanticHue | (string & {}) | null | undefined;

export type EditorWorkspaceDocSummary = Pick<
  DocumentRecord,
  "id" | "title" | "slug" | "kind" | "excerpt"
> & {
  readonly spaceId?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly updatedAt?: string | undefined;
  readonly icon?: string | null | undefined;
  readonly docStatus?: DocumentStatus | null | undefined;
};

export interface EditorSurfaceContextValue {
  readonly theme: EffectiveTheme;
  readonly paperMode?: ReaderPaperModePref | undefined;
  readonly readOnly: boolean;
  readonly workspaceDocs: readonly EditorWorkspaceDocSummary[];
  readonly spaces: readonly Pick<Space, "id" | "name" | "color" | "icon">[];
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onOpenWikilink?: ((target: string, event?: MouseEvent | React.MouseEvent) => void) | undefined;
  readonly onOpenDocument?: ((docId: DocumentId, publicShareToken?: string | null) => void) | undefined;
  readonly onSidePeekDocument?: ((docId: DocumentId) => void) | undefined;
  readonly onCreateMissingDoc?: ((title: string) => void) | undefined;
  readonly resolveTagColor?: TagColorResolver | undefined;
  readonly onQueryInkadeView?: ((spec: ViewQueryRequestInput) => Promise<ViewQueryResponse>) | undefined;
  readonly embeddedViewSnapshots?: Readonly<Record<string, ViewQueryResponse>> | undefined;
  readonly resolveTask?: ((taskId: string) => TaskEmbedSummary | null | undefined) | undefined;
  readonly embeddedTaskSnapshots?: Readonly<Record<string, TaskEmbedSummary>> | undefined;
  readonly onToggleTaskComplete?: ((taskId: string, nextCompleted: boolean) => void | Promise<unknown>) | undefined;
  readonly onOpenTask?: ((taskId: string) => void) | undefined;
  readonly onIssueArtifactTicket?: ((artifactId: DocumentArtifactId) => Promise<ArtifactSandboxTicket>) | undefined;
  readonly onSubmitArtifactComment?: ((artifactId: DocumentArtifactId, input: SubmitArtifactCommentInput) => Promise<DispatchEntityCommentResult>) | undefined;
  readonly onOpenSecuritySettings?: (() => void) | undefined;
}

const DEFAULT_SURFACE_CTX: EditorSurfaceContextValue = {
  theme: "light",
  paperMode: READER_PAPER_MODES.byKey.Default,
  readOnly: false,
  workspaceDocs: [],
  spaces: [],
  bindings: undefined,
  onOpenBinding: undefined,
  onOpenWikilink: undefined,
  onOpenDocument: undefined,
  onSidePeekDocument: undefined,
  onCreateMissingDoc: undefined,
  resolveTagColor: undefined,
  onQueryInkadeView: undefined,
  embeddedViewSnapshots: undefined,
  resolveTask: undefined,
  embeddedTaskSnapshots: undefined,
  onToggleTaskComplete: undefined,
  onOpenTask: undefined,
  onIssueArtifactTicket: undefined,
  onSubmitArtifactComment: undefined,
  onOpenSecuritySettings: undefined,
};

export const EditorSurfaceContext = createContext<EditorSurfaceContextValue>(DEFAULT_SURFACE_CTX);

export function useEditorSurface(): EditorSurfaceContextValue {
  return useContext(EditorSurfaceContext);
}

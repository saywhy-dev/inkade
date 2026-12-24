import type { EditableDocumentKind } from "@inkade/core";
import { DOCUMENT_KINDS, stripLeadingDuplicateTitle, type CreateDocumentInput, type SpaceId } from "@inkade/core";

export function buildCreateDocumentInputFromDraft(params: {
  readonly spaceId: SpaceId;
  readonly kind: EditableDocumentKind;
  readonly title: string;
  readonly contentMarkdown: string;
  readonly tags: readonly string[];
  readonly properties: Record<string, unknown> | null;
}): CreateDocumentInput {
  const cleanTitle = params.title.trim();
  const cleanBody = stripLeadingDuplicateTitle(params.contentMarkdown, cleanTitle);
  const fullMarkdown =
    params.kind === DOCUMENT_KINDS.byKey.Article
      ? cleanTitle
        ? cleanBody.trim()
          ? `# ${cleanTitle}\n\n${cleanBody}`
          : `# ${cleanTitle}\n\n`
        : cleanBody
      : cleanBody;
  return {
    spaceId: params.spaceId,
    kind: params.kind,
    title: cleanTitle,
    contentMarkdown: fullMarkdown,
    tags: [...params.tags],
    ...(params.properties && Object.keys(params.properties).length > 0
      ? { properties: params.properties }
      : {}),
  };
}


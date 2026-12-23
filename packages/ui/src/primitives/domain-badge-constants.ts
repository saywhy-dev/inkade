export const UI_DOCUMENT_KINDS = ["outline", "article", "clip"] as const;
export type UiDocumentKind = (typeof UI_DOCUMENT_KINDS)[number];

export const UI_HOST_BADGE_TONES = [
  "amber",
  "blue",
  "emerald",
  "violet",
  "rose",
] as const;

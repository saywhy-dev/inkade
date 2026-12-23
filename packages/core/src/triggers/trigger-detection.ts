import { defineLiteralSet } from "../domain-literals.ts";
export const TRIGGER_KINDS = /*#__PURE__*/ defineLiteralSet(["slash", "wikilink", "blockref", "mention"]);
export type TriggerKind = (typeof TRIGGER_KINDS.values)[number];

export interface TriggerMatch {
  readonly kind: TriggerKind;
  readonly query: string;
  readonly rangeFrom: number;
  readonly rangeTo: number;
}

/**
 * Detects active inline trigger tokens (`/`, `[[`, `((`, `@`) immediately
 * before the cursor inside a textblock.
 */
export function detectEditorTrigger(
  textBefore: string,
  cursorPos: number,
): TriggerMatch | null {
  const wikiMatch = /\[\[([^[\]]*)$/.exec(textBefore);
  if (wikiMatch) {
    return {
      kind: TRIGGER_KINDS.byKey.Wikilink,
      query: wikiMatch[1] ?? "",
      rangeFrom: cursorPos - wikiMatch[0].length,
      rangeTo: cursorPos,
    };
  }

  const blockRefMatch = /\(\(([^()]*)$/.exec(textBefore);
  if (blockRefMatch) {
    return {
      kind: TRIGGER_KINDS.byKey.Blockref,
      query: blockRefMatch[1] ?? "",
      rangeFrom: cursorPos - blockRefMatch[0].length,
      rangeTo: cursorPos,
    };
  }

  const slashMatch = /(?:^|\s)(\/([^\s]*))$/.exec(textBefore);
  if (slashMatch?.[1]) {
    return {
      kind: TRIGGER_KINDS.byKey.Slash,
      query: slashMatch[2] ?? "",
      rangeFrom: cursorPos - slashMatch[1].length,
      rangeTo: cursorPos,
    };
  }

  const mentionMatch = /(?:^|\s)(@([^\s@]*))$/.exec(textBefore);
  if (mentionMatch?.[1]) {
    return {
      kind: TRIGGER_KINDS.byKey.Mention,
      query: mentionMatch[2] ?? "",
      rangeFrom: cursorPos - mentionMatch[1].length,
      rangeTo: cursorPos,
    };
  }

  return null;
}

export function triggersEqual(a: TriggerMatch | null, b: TriggerMatch | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.kind === b.kind &&
    a.query === b.query &&
    a.rangeFrom === b.rangeFrom &&
    a.rangeTo === b.rangeTo
  );
}

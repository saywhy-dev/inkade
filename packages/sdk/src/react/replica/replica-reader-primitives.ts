import { isPlainRecord, type DocumentRecord, type OutlineNode } from "@inkade/core";

/**
 * Narrow replica row guards and comparators shared by the list readers and the
 * document/outline snapshot readers, so neither has to import the other.
 */

export function compareLexicalAsc(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function compareLexicalDesc(a: string, b: string): number {
  if (a > b) return -1;
  if (a < b) return 1;
  return 0;
}

export function isStoredDocumentRecord(data: unknown): data is DocumentRecord {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.spaceId === "string" &&
    typeof data.kind === "string" &&
    typeof data.title === "string"
  );
}

export function isStoredOutlineNode(data: unknown): data is OutlineNode {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.documentId === "string" &&
    typeof data.orderKey === "string"
  );
}

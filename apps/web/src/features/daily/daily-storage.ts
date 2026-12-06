import type { DocumentId } from "@inkade/core";
import { readStorageRaw, writeStorageString } from "../../lib/storage.ts";

const DAILY_TEMPLATE_APPLIED_PREFIX = "inkade:daily-tpl-applied:";
const DAILY_ROLLOVER_DISMISSED_PREFIX = "inkade:rollover-dismissed:";

function getDailyStorage(): Storage | undefined {
  return typeof window !== "undefined" ? window.localStorage : undefined;
}

export function hasAppliedDailyTemplate(documentId: DocumentId): boolean {
  return readStorageRaw(getDailyStorage(), `${DAILY_TEMPLATE_APPLIED_PREFIX}${documentId}`) === "1";
}

export function markDailyTemplateApplied(documentId: DocumentId): void {
  writeStorageString(getDailyStorage(), `${DAILY_TEMPLATE_APPLIED_PREFIX}${documentId}`, "1");
}

export function isRolloverDismissedForDoc(documentId: DocumentId): boolean {
  return (
    readStorageRaw(getDailyStorage(), `${DAILY_ROLLOVER_DISMISSED_PREFIX}${documentId}`) === "1"
  );
}

export function markRolloverDismissedForDoc(documentId: DocumentId): void {
  writeStorageString(getDailyStorage(), `${DAILY_ROLLOVER_DISMISSED_PREFIX}${documentId}`, "1");
}

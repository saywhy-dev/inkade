import { formatLocalIsoDate } from "@inkade/core";

export function getLocalIsoDate(date = new Date()): string {
  return formatLocalIsoDate(date);
}

import { isPlainRecord } from "@inkade/core";

/**
 * Shared safe record readers for mobile local vault SQLite rows, JSON payloads,
 * query normalizers, and ZIP backup serialization (`DUP-1`).
 */

export function readStr(record: Record<string, unknown>, key: string): string | null {
  const val = record[key];
  return typeof val === "string" ? val : null;
}

export function readStrOr(record: Record<string, unknown>, key: string, fallback: string): string {
  const val = record[key];
  return typeof val === "string" ? val : fallback;
}

export function readStrOrEmpty(record: Record<string, unknown>, key: string): string {
  return readStrOr(record, key, "");
}

export function readBoolInt(record: Record<string, unknown>, key: string): number {
  return record[key] === true || record[key] === 1 ? 1 : 0;
}

export function readNullableBool(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export function readNumOr(record: Record<string, unknown>, key: string, fallback: number): number {
  const val = record[key];
  return typeof val === "number" && Number.isFinite(val) ? val : fallback;
}

export function readNumOrNull(record: Record<string, unknown>, key: string): number | null {
  const val = record[key];
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

export function readStrArray(record: Record<string, unknown>, key: string): string[] {
  const val = record[key];
  if (!Array.isArray(val)) return [];
  return val.filter((item): item is string => typeof item === "string");
}

export function readPlainRecordOrNull(value: unknown): Record<string, unknown> | null {
  return isPlainRecord(value) ? value : null;
}

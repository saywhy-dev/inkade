import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import { InkadeError } from "./errors.ts";

const MAX_ORDER_KEY_CHARS = 256;
const ORDER_KEY_SHAPE_REGEX = /^[A-Za-z][0-9A-Za-z]+$/;

/**
 * Validates that an incoming `orderKey` is a syntactically well-formed base-62
 * fractional-indexing key with bounded length so callers cannot inject invalid keys.
 */
export function isValidOrderKey(orderKey: string): boolean {
  if (typeof orderKey !== "string") return false;
  if (orderKey.length < 2 || orderKey.length > MAX_ORDER_KEY_CHARS) return false;
  if (!ORDER_KEY_SHAPE_REGEX.test(orderKey)) return false;
  try {
    generateKeyBetween(orderKey, null);
    generateKeyBetween(null, orderKey);
    return true;
  } catch {
    // intentional-fallback: best-effort check failed; treat as false
    return false;
  }
}

/**
 * Generates an opaque lexicographically sortable fractional index key between `prevKey` and `nextKey`.
 */
export function createOrderKeyBetween(prevKey: string | null, nextKey: string | null): string {
  if (prevKey !== null && nextKey !== null && prevKey >= nextKey) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Invalid orderKey range: "${prevKey}" must be strictly less than "${nextKey}"`,
    );
  }
  try {
    return generateKeyBetween(prevKey, nextKey);
  } catch (error) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      error instanceof Error ? error.message : "Failed to generate orderKey",
    );
  }
}

/**
 * Generates `count` sorted fractional index keys between `prevKey` and `nextKey`.
 */
export function createOrderKeysBetween(
  prevKey: string | null,
  nextKey: string | null,
  count: number,
): string[] {
  if (!Number.isInteger(count) || count < 0) {
    throw new InkadeError("VALIDATION_ERROR", `Invalid orderKey count: ${count}`);
  }
  if (count === 0) return [];
  if (prevKey !== null && nextKey !== null && prevKey >= nextKey) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Invalid orderKey range: "${prevKey}" must be strictly less than "${nextKey}"`,
    );
  }
  try {
    return generateNKeysBetween(prevKey, nextKey, count);
  } catch (error) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      error instanceof Error ? error.message : "Failed to generate orderKeys",
    );
  }
}

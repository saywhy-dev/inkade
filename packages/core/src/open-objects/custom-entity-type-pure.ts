/**
 * Zod-free custom entity type contract for lightweight hosts and SDK runtime paths.
 */

export const CUSTOM_ENTITY_TYPE_SLUG_RE = /^[a-z][a-z0-9_]{0,63}$/;
export const CUSTOM_ENTITY_TYPE_RE = /^custom:[a-z][a-z0-9_]{0,63}$/;

export type CustomEntityType = `custom:${string}`;

export function isCustomEntityType(value: string): value is CustomEntityType {
  return CUSTOM_ENTITY_TYPE_RE.test(value);
}

/**
 * Unified `@inkade/core/mobile-bridge` subpath entrypoint combining the Zod schemas
 * (`mobile-bridge.ts`) and runtime envelope parser (`mobile-bridge-runtime.ts`)
 * without introducing a circular import between them.
 */
export * from "./mobile-bridge.ts";
export * from "./mobile-bridge-runtime.ts";

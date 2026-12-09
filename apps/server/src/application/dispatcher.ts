/**
 * Facade for the REST use-case dispatcher. The handler table and audit wrapper are split into
 * cohesive submodules under `./dispatch/`; this module preserves the original public import path.
 */
/** Stable facade identifier used by diagnostics and tooling. */
export const USE_CASE_DISPATCHER_FACADE = "use-case-dispatcher" as const;

export { createUseCaseDispatcher } from "./dispatch/dispatcher.ts";
export type {
  UseCaseDispatcherDeps,
  RestUseCaseArgsMap,
  RestUseCaseOp,
  DispatchRequest,
  UseCaseDispatcher,
} from "./dispatch/types.ts";

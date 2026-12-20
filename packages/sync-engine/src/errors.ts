import type {
  SyncEngineOperationErrorCode,
  SyncEngineOperationErrorDetails,
} from "./core/engine-types.ts";

/** Typed failure for explicit engine operations that must not be silently swallowed. */
export class SyncEngineOperationError extends Error {
  readonly code: SyncEngineOperationErrorCode;
  readonly details?: SyncEngineOperationErrorDetails | undefined;

  constructor(
    code: SyncEngineOperationErrorCode,
    message: string,
    details?: SyncEngineOperationErrorDetails,
  ) {
    super(message);
    this.name = "SyncEngineOperationError";
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

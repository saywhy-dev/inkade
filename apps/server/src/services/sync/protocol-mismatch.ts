import {
  InkadeError,
  PROTOCOL_VERSION_MISMATCH,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
} from "@inkade/core";

interface SyncProtocolVersionMismatchDetails {
  readonly [key: string]: unknown;
  readonly protocolVersion?: number | undefined;
  readonly minProtocolVersion?: number | undefined;
  readonly maxProtocolVersion?: number | undefined;
  readonly supportedMinProtocolVersion: number;
  readonly supportedMaxProtocolVersion: number;
}

/**
 * Explicit wire-level protocol mismatch error shared by sync push/pull. `PROTOCOL_VERSION_MISMATCH`
 * is a first-class InkadeErrorCode (HTTP 400), so clients can enter their blocked/recovery state
 * instead of treating the response as a validation failure.
 */
export class SyncProtocolVersionMismatchError extends InkadeError {
  constructor(message: string, details: SyncProtocolVersionMismatchDetails) {
    super(PROTOCOL_VERSION_MISMATCH, message, details);
    this.name = "SyncProtocolVersionMismatchError";
  }
}

export function createSyncProtocolVersionMismatchError(
  protocolVersion: number,
): SyncProtocolVersionMismatchError {
  return new SyncProtocolVersionMismatchError(
    `Unsupported sync protocolVersion ${protocolVersion}`,
    {
      protocolVersion,
      supportedMinProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
      supportedMaxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    },
  );
}

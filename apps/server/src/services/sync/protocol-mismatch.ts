import {
  checkSyncProtocolVersion,
  InkadeError,
  PROTOCOL_VERSION_MISMATCH,
  resolveSyncProtocolRange,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
  syncChecksumsProtocolHeaderSchema,
  syncPullProtocolHeaderSchema,
  syncPushProtocolHeaderSchema,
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

export function createSyncProtocolRangeMismatchError(
  minVersion: number | undefined,
  maxVersion: number | undefined,
): SyncProtocolVersionMismatchError {
  let label: string;
  if (minVersion !== undefined && maxVersion !== undefined) {
    label = `[${minVersion}, ${maxVersion}]`;
  } else if (maxVersion !== undefined) {
    label = `(.., ${maxVersion}]`;
  } else {
    label = `[${minVersion ?? "?"}, ..)`;
  }
  return new SyncProtocolVersionMismatchError(
    `Unsupported sync protocol version range ${label}`,
    {
      ...(minVersion !== undefined ? { minProtocolVersion: minVersion } : {}),
      ...(maxVersion !== undefined ? { maxProtocolVersion: maxVersion } : {}),
      supportedMinProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
      supportedMaxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    },
  );
}

function assertCompatibleSingleVersionHeader(
  rawBody: Record<string, unknown>,
  schema: typeof syncPushProtocolHeaderSchema | typeof syncChecksumsProtocolHeaderSchema,
): void {
  const parsed = schema.safeParse(rawBody);
  if (!parsed.success || parsed.data.protocolVersion === undefined) {
    return;
  }
  const check = checkSyncProtocolVersion(parsed.data.protocolVersion);
  if (!check.ok) {
    throw createSyncProtocolVersionMismatchError(parsed.data.protocolVersion);
  }
}

export function assertCompatibleSyncProtocolHeader(rawBody: Record<string, unknown>): void {
  assertCompatibleSingleVersionHeader(rawBody, syncPushProtocolHeaderSchema);
}

export function assertCompatibleSyncChecksumsProtocolHeader(
  rawBody: Record<string, unknown>,
): void {
  assertCompatibleSingleVersionHeader(rawBody, syncChecksumsProtocolHeaderSchema);
}

export function assertCompatibleSyncPullProtocolHeader(rawBody: Record<string, unknown>): void {
  const parsed = syncPullProtocolHeaderSchema.safeParse(rawBody);
  if (!parsed.success) {
    return;
  }
  const resolution = resolveSyncProtocolRange(
    parsed.data.minProtocolVersion,
    parsed.data.maxProtocolVersion,
  );
  if (resolution.kind === "mismatch") {
    throw createSyncProtocolRangeMismatchError(
      parsed.data.minProtocolVersion,
      parsed.data.maxProtocolVersion,
    );
  }
}

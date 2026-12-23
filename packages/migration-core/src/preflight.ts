import { CORE_ENTITY_TYPES, DOCUMENT_VISIBILITIES, ENTITY_TYPE_MANIFEST_HASH, SYNC_MAX_PROTOCOL_VERSION, checkSyncProtocolVersion, defineLiteralSet, isPlainRecord } from "@inkade/core/pure";

export const MIGRATION_MODES = /*#__PURE__*/ defineLiteralSet(["blank_remote", "merge_existing"]);
export type MigrationMode = (typeof MIGRATION_MODES.values)[number];
export const BLANK_REMOTE_SEED_POLICIES = /*#__PURE__*/ defineLiteralSet(["require_empty", "clear_pristine_seeds"]);
export type BlankRemoteSeedPolicy = (typeof BLANK_REMOTE_SEED_POLICIES.values)[number];

export interface MigrationFieldIssue {
  readonly entityType: string; readonly entityId: string; readonly field: string;
  readonly severity: "blocking" | "lossy"; readonly reason: string;
}
export interface MigrationPreflightBlocker { readonly code: string; readonly message: string; }
export interface MigrationTargetPreflightInfo {
  readonly targetWorkspaceId: string | null; readonly protocolVersion?: number | undefined;
  readonly entityTypeManifestHash?: string | undefined; readonly workspaceSchemaVersion?: number | null | undefined;
  readonly canWrite?: boolean | undefined; readonly userDocumentCount: number; readonly userTaskCount: number;
  readonly userProjectCount: number; readonly pristineSeedDocumentIds?: readonly string[] | undefined;
  readonly targetSpaceIds?: readonly string[] | undefined;
}
export interface MigrationPreflightInput {
  readonly mode: MigrationMode; readonly blankRemoteSeedPolicy?: BlankRemoteSeedPolicy | undefined;
  readonly target: MigrationTargetPreflightInfo;
  readonly sourceEntities?: readonly { readonly entityType: string; readonly id: string; readonly data?: Readonly<Record<string, unknown>> | undefined }[] | undefined;
  readonly minSupportedSchemaVersion?: number | undefined; readonly maxSupportedSchemaVersion?: number | undefined;
  readonly extraBlockingFields?: readonly MigrationFieldIssue[] | undefined;
  readonly extraLossyFields?: readonly MigrationFieldIssue[] | undefined;
}
export interface MigrationPreflightReport {
  readonly allowed: boolean; readonly mode: MigrationMode; readonly protocolVersion: number;
  readonly entityTypeManifestHash: string; readonly workspaceSchemaVersion: number | null;
  readonly targetWorkspaceId: string | null; readonly requiresPristineSeedPurge: boolean;
  readonly pristineSeedDocumentIds: readonly string[]; readonly targetSpaceIds: readonly string[];
  readonly blockers: readonly MigrationPreflightBlocker[];
  readonly blockingFields: readonly MigrationFieldIssue[]; readonly lossyFields: readonly MigrationFieldIssue[];
  readonly warnings: readonly string[];
}

const LOSSY_TIMESTAMP_FIELDS = ["archivedAt", "trashedAt", "canceledAt", "completedAt"] as const;

/** Surfaces entity fields that cannot be preserved verbatim across remote migration targets. */
export function detectMigrationFieldIssues(
  entities: readonly { readonly entityType: string; readonly id: string; readonly data?: Readonly<Record<string, unknown>> | undefined }[],
): { readonly blockingFields: MigrationFieldIssue[]; readonly lossyFields: MigrationFieldIssue[] } {
  const blockingFields: MigrationFieldIssue[] = [];
  const lossyFields: MigrationFieldIssue[] = [];
  for (const entity of entities) {
    const data = isPlainRecord(entity.data) ? entity.data : {};
    const addLossy = (field: string, reason: string): void => {
      lossyFields.push({ entityType: entity.entityType, entityId: entity.id, field, severity: "lossy", reason });
    };
    if (Array.isArray(data["aliases"]) && data["aliases"].length > 0) addLossy("aliases", "Document aliases may not be preserved verbatim");
    if (entity.entityType === CORE_ENTITY_TYPES.byKey.Project && Array.isArray(data["tags"]) && data["tags"].length > 0) {
      addLossy("tags", "Project tags may not be preserved verbatim");
    }
    if (data["visibility"] === DOCUMENT_VISIBILITIES.byKey.SystemHidden) addLossy("visibility", "system_hidden visibility may not be preserved verbatim");
    for (const field of LOSSY_TIMESTAMP_FIELDS) {
      const value = data[field];
      if (typeof value === "string" && value.trim().length > 0) addLossy(field, `Original ${field} timestamp may not be preserved verbatim`);
    }
  }
  const cmp = (a: MigrationFieldIssue, b: MigrationFieldIssue): number =>
    a.entityType.localeCompare(b.entityType) || a.entityId.localeCompare(b.entityId) || a.field.localeCompare(b.field);
  blockingFields.sort(cmp); lossyFields.sort(cmp);
  return { blockingFields, lossyFields };
}

function checkSchemaVersion(v: number | null, min: number | undefined, max: number | undefined): MigrationPreflightBlocker | null {
  if (v === null) return null;
  if (!Number.isInteger(v) || v < 0) return { code: "INVALID_WORKSPACE_SCHEMA_VERSION", message: `Invalid workspaceSchemaVersion: ${JSON.stringify(v)}` };
  if (min !== undefined && v < min) return { code: "WORKSPACE_SCHEMA_TOO_OLD", message: `workspaceSchemaVersion ${v} < minimum ${min}` };
  if (max !== undefined && v > max) return { code: "WORKSPACE_SCHEMA_TOO_NEW", message: `workspaceSchemaVersion ${v} > maximum ${max}` };
  return null;
}

/** Evaluates pre-migration readiness across protocol, manifest, schema version, permissions, target emptiness, and field fidelity. */
export function evaluateMigrationPreflight(input: MigrationPreflightInput): MigrationPreflightReport {
  const { target, mode } = input;
  const protocolVersion = target.protocolVersion ?? SYNC_MAX_PROTOCOL_VERSION;
  const entityTypeManifestHash = target.entityTypeManifestHash ?? ENTITY_TYPE_MANIFEST_HASH;
  const workspaceSchemaVersion = target.workspaceSchemaVersion === undefined ? null : target.workspaceSchemaVersion;
  const pristineSeedDocumentIds = target.pristineSeedDocumentIds ? [...target.pristineSeedDocumentIds] : [];
  const targetSpaceIds = target.targetSpaceIds ? [...target.targetSpaceIds] : [];
  const blockers: MigrationPreflightBlocker[] = [];
  const warnings: string[] = [];

  if (target.canWrite === false) blockers.push({ code: "FORBIDDEN", message: "Target account lacks write permission." });
  const versionCheck = checkSyncProtocolVersion(protocolVersion);
  if (!versionCheck.ok) blockers.push({ code: "SYNC_PROTOCOL_MISMATCH", message: `protocolVersion ${protocolVersion} outside [${versionCheck.min}, ${versionCheck.max}].` });
  if (entityTypeManifestHash !== ENTITY_TYPE_MANIFEST_HASH) blockers.push({ code: "SYNC_MANIFEST_MISMATCH", message: `Manifest hash mismatch: expected ${ENTITY_TYPE_MANIFEST_HASH}.` });
  const schemaBlocker = checkSchemaVersion(workspaceSchemaVersion, input.minSupportedSchemaVersion, input.maxSupportedSchemaVersion);
  if (schemaBlocker) blockers.push(schemaBlocker);

  const hasUserContent = target.userDocumentCount > 0 || target.userTaskCount > 0 || target.userProjectCount > 0;
  let requiresPristineSeedPurge = false;
  if (mode === "blank_remote") {
    if (hasUserContent) {
      blockers.push({ code: "REMOTE_WORKSPACE_NOT_EMPTY", message: `Target contains ${target.userDocumentCount} docs, ${target.userTaskCount} tasks, ${target.userProjectCount} projects.` });
    } else if (pristineSeedDocumentIds.length > 0) {
      if (input.blankRemoteSeedPolicy === "clear_pristine_seeds") requiresPristineSeedPurge = true;
      else blockers.push({ code: "REMOTE_WORKSPACE_PRISTINE_SEEDS", message: `Target contains ${pristineSeedDocumentIds.length} pristine seed document(s); explicit confirmation required.` });
    }
  } else if (hasUserContent) {
    warnings.push(`merge_existing mode will reconcile against ${target.userDocumentCount} docs, ${target.userTaskCount} tasks, ${target.userProjectCount} projects.`);
  }

  const detected = input.sourceEntities ? detectMigrationFieldIssues(input.sourceEntities) : { blockingFields: [], lossyFields: [] };
  const blockingFields = input.extraBlockingFields ? [...detected.blockingFields, ...input.extraBlockingFields] : [...detected.blockingFields];
  const lossyFields = input.extraLossyFields ? [...detected.lossyFields, ...input.extraLossyFields] : [...detected.lossyFields];
  if (blockingFields.length > 0) blockers.push({ code: "BLOCKING_FIELDS_DETECTED", message: `Blocked by ${blockingFields.length} unsupported field(s).` });
  if (lossyFields.length > 0) warnings.push(`Detected ${lossyFields.length} potentially lossy field(s).`);

  return {
    allowed: blockers.length === 0, mode, protocolVersion, entityTypeManifestHash, workspaceSchemaVersion,
    targetWorkspaceId: target.targetWorkspaceId, requiresPristineSeedPurge, pristineSeedDocumentIds,
    targetSpaceIds, blockers, blockingFields, lossyFields, warnings,
  };
}

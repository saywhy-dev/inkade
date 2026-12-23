import {
  ALL_TAG_REFERENCE_SITES,
  CORE_ENTITY_TYPES,
  CVR_ROOT_ENTITY_TYPES,
  ENTITY_REGISTRY,
  ENTITY_SYNC_CLASSES,
  ENTITY_TYPE_MANIFEST_HASH,
  SPACE_SCOPED_ENTITY_TYPES,
  WORKSPACE_SCOPED_ENTITY_TYPES,
  getEntityDescriptor,
  getEntitySyncMetadata,
  isKnownSyncEntityType,
  type EntityCascadeRule,
  type EntityDependencyTier,
  type EntityModuleDescriptor,
  type EntitySyncClass,
  type EntitySyncMetadata,
  type EntityTagReferenceSite,
  type EntityType,
} from "./entity-registry-pure.ts";
import { ID_PREFIXES } from "./ids-pure.ts";
import {
  PROTOCOL_LITE_CLASS_A_ENTITY_TYPES,
  PROTOCOL_LITE_CLASS_B_ENTITY_TYPES,
  PROTOCOL_LITE_ENTITY_TYPES,
  PROTOCOL_LITE_ID_PREFIXES,
  PROTOCOL_LITE_MANIFEST_HASH,
  PROTOCOL_LITE_SYNC_PROTOCOL_VERSION,
} from "./protocol-lite.ts";
import { SYNC_MAX_PROTOCOL_VERSION } from "./types/sync.ts";

export {
  ALL_TAG_REFERENCE_SITES,
  CORE_ENTITY_TYPES,
  CVR_ROOT_ENTITY_TYPES,
  ENTITY_REGISTRY,
  ENTITY_SYNC_CLASSES,
  ENTITY_TYPE_MANIFEST_HASH,
  SPACE_SCOPED_ENTITY_TYPES,
  WORKSPACE_SCOPED_ENTITY_TYPES,
  getEntityDescriptor,
  getEntitySyncMetadata,
  isKnownSyncEntityType,
  type EntityCascadeRule,
  type EntityDependencyTier,
  type EntityModuleDescriptor,
  type EntitySyncClass,
  type EntitySyncMetadata,
  type EntityTagReferenceSite,
  type EntityType,
};

export interface ProtocolLiteParitySnapshot {
  readonly syncProtocolVersion: number;
  readonly classAEntityTypes: readonly string[];
  readonly classBEntityTypes: readonly string[];
  readonly entityTypes: readonly string[];
  readonly idPrefixes: Readonly<Record<string, string>>;
  readonly manifestHash: string;
}

export interface ValidateEntityRegistryInput {
  readonly registry: Readonly<Record<string, EntityModuleDescriptor>>;
  readonly protocolLite: ProtocolLiteParitySnapshot;
  readonly idPrefixes: Readonly<Record<string, string>>;
  readonly manifestHash: string;
}

function assertDescriptorIntegrity(
  registry: Readonly<Record<string, EntityModuleDescriptor>>,
  syncableSet: ReadonlySet<string>,
  validPrefixes: ReadonlySet<string>,
): void {
  const seenPrefixes = new Set<string>();
  const registeredKeys = Object.keys(registry);
  if (registeredKeys.length !== CORE_ENTITY_TYPES.values.length) {
    throw new Error(`ENTITY_REGISTRY key count ${registeredKeys.length} !== CORE_ENTITY_TYPES ${CORE_ENTITY_TYPES.values.length}`);
  }
  for (const entityType of CORE_ENTITY_TYPES.values) {
    const entry = registry[entityType];
    if (!entry) throw new Error(`Missing ENTITY_REGISTRY descriptor for "${entityType}"`);
    if (entry.entityType !== entityType) throw new Error(`Mismatched entityType on "${entityType}"`);
    if (entry.labelKey !== `entities.${entityType}`) throw new Error(`Mismatched labelKey on "${entityType}"`);
    if (entry.idPrefix !== null) {
      if (!validPrefixes.has(entry.idPrefix)) throw new Error(`Unknown idPrefix "${entry.idPrefix}" on "${entityType}"`);
      if (seenPrefixes.has(entry.idPrefix)) throw new Error(`Duplicate idPrefix "${entry.idPrefix}" on "${entityType}"`);
      seenPrefixes.add(entry.idPrefix);
    }
    for (const cascade of entry.cascadeOnDelete) {
      if (!syncableSet.has(cascade.entityType)) throw new Error(`Cascade target "${cascade.entityType}" on "${entityType}" is not syncable`);
    }
  }
}

function assertProtocolLiteParity(input: ValidateEntityRegistryInput): void {
  const { registry, protocolLite, idPrefixes, manifestHash } = input;
  if (protocolLite.syncProtocolVersion !== SYNC_MAX_PROTOCOL_VERSION) {
    throw new Error(
      `Expected protocol-lite version ${SYNC_MAX_PROTOCOL_VERSION}, got ${String(protocolLite.syncProtocolVersion)}`,
    );
  }
  const classA = CORE_ENTITY_TYPES.values.filter((t) => registry[t]?.syncClass === ENTITY_SYNC_CLASSES.byKey.A);
  const classB = CORE_ENTITY_TYPES.values.filter((t) => registry[t]?.syncClass === ENTITY_SYNC_CLASSES.byKey.B);
  if (classA.join(",") !== protocolLite.classAEntityTypes.join(",")) throw new Error("protocol-lite classA entity list drifted from ENTITY_REGISTRY");
  if (classB.join(",") !== protocolLite.classBEntityTypes.join(",")) throw new Error("protocol-lite classB entity list drifted from ENTITY_REGISTRY");
  if ([...classA, ...classB].join(",") !== protocolLite.entityTypes.join(",")) throw new Error("protocol-lite combined entity list drifted from ENTITY_REGISTRY");
  for (const [key, prefix] of Object.entries(protocolLite.idPrefixes)) {
    if (idPrefixes[key] !== prefix) throw new Error(`protocol-lite ID prefix "${key}" (${prefix}) drifted from ID_PREFIXES`);
  }
  if (protocolLite.manifestHash !== manifestHash) throw new Error(`PROTOCOL_LITE_MANIFEST_HASH (${protocolLite.manifestHash}) !== ENTITY_TYPE_MANIFEST_HASH (${manifestHash})`);
}

export function validateEntityRegistry(input: ValidateEntityRegistryInput): void {
  assertDescriptorIntegrity(input.registry, new Set<string>(input.protocolLite.entityTypes), new Set<string>(Object.values(input.idPrefixes)));
  assertProtocolLiteParity(input);
}

export function assertRegistryComplete(): void {
  validateEntityRegistry({
    registry: ENTITY_REGISTRY,
    protocolLite: {
      syncProtocolVersion: PROTOCOL_LITE_SYNC_PROTOCOL_VERSION,
      classAEntityTypes: PROTOCOL_LITE_CLASS_A_ENTITY_TYPES.values,
      classBEntityTypes: PROTOCOL_LITE_CLASS_B_ENTITY_TYPES.values,
      entityTypes: PROTOCOL_LITE_ENTITY_TYPES.values,
      idPrefixes: PROTOCOL_LITE_ID_PREFIXES,
      manifestHash: PROTOCOL_LITE_MANIFEST_HASH,
    },
    idPrefixes: ID_PREFIXES,
    manifestHash: ENTITY_TYPE_MANIFEST_HASH,
  });
}

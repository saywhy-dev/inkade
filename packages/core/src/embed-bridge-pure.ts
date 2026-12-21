import { defineLiteralSet } from "./domain-literals.ts";
import { CORE_ENTITY_TYPES, type EntityType } from "./domain-constants-pure.ts";
import { isCustomEntityType } from "./open-objects/custom-entity-type-pure.ts";
import type { OpenEntityType } from "./open-objects/types.ts";
import { isPlainRecord } from "./utils/object.ts";
import { isSafeExternalUrl } from "./utils/url.ts";

export const INKADE_EMBED_PROTOCOL = "inkade.embed.v1" as const;

export const EMBED_SAVE_STATES = /*#__PURE__*/ defineLiteralSet([
  "saved",
  "saving",
  "unsaved",
  "reconnecting",
  "readonly",
]);
export type EmbedSaveState = (typeof EMBED_SAVE_STATES.values)[number];

export interface EmbedEntityRef {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
}

export interface EmbedSelectionAnchor {
  readonly quote: string;
  readonly headingSlug?: string | undefined;
  readonly startOffset?: number | undefined;
  readonly endOffset?: number | undefined;
}

export interface InkadeReadyPayload {
  readonly version: string;
  readonly currentPath: string;
}

export interface InkadeRouteChangedPayload {
  readonly path: string;
  readonly documentId?: string | undefined;
  readonly spaceId?: string | undefined;
  readonly dailyDate?: string | undefined;
}

export interface InkadeStatusChangedPayload {
  readonly waitingCount: number;
  readonly unreadDocsCount: number;
  readonly activeToolCalls: number;
}

export interface InkadeSaveStateChangedPayload {
  readonly state: EmbedSaveState;
  readonly leaveLosesWork: boolean;
}

export interface InkadePlaceChangedPayload {
  readonly documentId?: string | undefined;
  readonly entityType?: EntityType | undefined;
  readonly entityId?: string | undefined;
  readonly headingSlug?: string | undefined;
  readonly nodeId?: string | undefined;
  readonly commentId?: string | undefined;
}

export interface InkadeRequestSpawnThreadPayload {
  readonly documentId?: string | undefined;
  readonly documentTitle?: string | undefined;
  readonly target?: EmbedEntityRef | undefined;
  readonly entityTitle?: string | undefined;
  readonly nodeId?: string | null | undefined;
  readonly selectionAnchor?: EmbedSelectionAnchor | null | undefined;
  readonly prompt: string;
  readonly title: string;
  readonly projectRuleId?: string | undefined;
}

export interface InkadeBridgeBindingRef {
  readonly id: string;
  readonly workspaceId?: string | undefined;
  readonly documentId?: string | undefined;
  readonly target?: EmbedEntityRef | undefined;
  readonly nodeId?: string | null | undefined;
  readonly adeKind: string;
  readonly externalWorkspaceId?: string | null | undefined;
  readonly externalThreadId: string;
  readonly deepLink?: string | null | undefined;
  readonly title: string;
  readonly status: string;
}

export interface InkadeRequestOpenThreadPayload {
  readonly binding: InkadeBridgeBindingRef;
}

export interface InkadeRequestCopyPayload {
  readonly text: string;
}

export interface InkadeRequestOpenUrlPayload {
  readonly url: string;
}

export type InkadeToHostMessage =
  | {
      readonly protocol: typeof INKADE_EMBED_PROTOCOL;
      readonly type: "inkade.ready";
      readonly requestId?: string | undefined;
      readonly payload: InkadeReadyPayload;
    }
  | {
      readonly protocol: typeof INKADE_EMBED_PROTOCOL;
      readonly type: "inkade.route_changed";
      readonly requestId?: string | undefined;
      readonly payload: InkadeRouteChangedPayload;
    }
  | {
      readonly protocol: typeof INKADE_EMBED_PROTOCOL;
      readonly type: "inkade.status_changed";
      readonly requestId?: string | undefined;
      readonly payload: InkadeStatusChangedPayload;
    }
  | {
      readonly protocol: typeof INKADE_EMBED_PROTOCOL;
      readonly type: "inkade.save_state_changed";
      readonly requestId?: string | undefined;
      readonly payload: InkadeSaveStateChangedPayload;
    }
  | {
      readonly protocol: typeof INKADE_EMBED_PROTOCOL;
      readonly type: "inkade.place_changed";
      readonly requestId?: string | undefined;
      readonly payload: InkadePlaceChangedPayload;
    }
  | {
      readonly protocol: typeof INKADE_EMBED_PROTOCOL;
      readonly type: "inkade.request.spawn_thread";
      readonly requestId: string;
      readonly payload: InkadeRequestSpawnThreadPayload;
    }
  | {
      readonly protocol: typeof INKADE_EMBED_PROTOCOL;
      readonly type: "inkade.request.open_thread";
      readonly requestId: string;
      readonly payload: InkadeRequestOpenThreadPayload;
    }
  | {
      readonly protocol: typeof INKADE_EMBED_PROTOCOL;
      readonly type: "inkade.request.copy";
      readonly requestId: string;
      readonly payload: InkadeRequestCopyPayload;
    }
  | {
      readonly protocol: typeof INKADE_EMBED_PROTOCOL;
      readonly type: "inkade.request.open_url";
      readonly requestId: string;
      readonly payload: InkadeRequestOpenUrlPayload;
    };

const INVALID = Symbol("invalid");
type Maybe<T> = T | undefined | typeof INVALID;

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.length >= 1;
}

function isNonNegInt(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

function isOpenEntityTypeValue(v: unknown): v is OpenEntityType {
  return typeof v === "string" && (CORE_ENTITY_TYPES.is(v) || isCustomEntityType(v));
}

function optStr(obj: Record<string, unknown>, key: string): Maybe<string> {
  const v = obj[key];
  if (v === undefined) return undefined;
  return typeof v === "string" ? v : INVALID;
}

function optNonEmptyStr(obj: Record<string, unknown>, key: string): Maybe<string> {
  const v = obj[key];
  if (v === undefined) return undefined;
  return isNonEmptyString(v) ? v : INVALID;
}

function optTrimmedNonEmptyStr(obj: Record<string, unknown>, key: string): Maybe<string> {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string") return INVALID;
  const trimmed = v.trim();
  return trimmed.length >= 1 ? trimmed : INVALID;
}

function optNullableStr(obj: Record<string, unknown>, key: string): Maybe<string | null> {
  const v = obj[key];
  if (v === undefined || v === null) return v;
  return typeof v === "string" ? v : INVALID;
}

function optNonNegInt(obj: Record<string, unknown>, key: string): Maybe<number> {
  const v = obj[key];
  if (v === undefined) return undefined;
  return isNonNegInt(v) ? v : INVALID;
}

function optEntityType(obj: Record<string, unknown>, key: string): Maybe<EntityType> {
  const v = obj[key];
  if (v === undefined) return undefined;
  return CORE_ENTITY_TYPES.is(v) ? v : INVALID;
}

function assignIfDefined<T extends object, K extends keyof T>(
  target: T,
  key: K,
  value: T[K] | undefined,
): void {
  if (value !== undefined) target[key] = value;
}

function parseEntityRef(raw: unknown): EmbedEntityRef | null {
  if (!isPlainRecord(raw)) return null;
  if (!isOpenEntityTypeValue(raw.entityType)) return null;
  if (typeof raw.entityId !== "string") return null;
  const entityId = raw.entityId.trim();
  if (entityId.length < 1 || entityId.length > 160) return null;
  return { entityType: raw.entityType, entityId };
}

function optEntityRef(obj: Record<string, unknown>, key: string): Maybe<EmbedEntityRef> {
  const v = obj[key];
  if (v === undefined) return undefined;
  return parseEntityRef(v) ?? INVALID;
}

function parseSelectionAnchor(raw: unknown): Maybe<EmbedSelectionAnchor | null> {
  if (raw === undefined || raw === null) return raw;
  if (!isPlainRecord(raw) || !isNonEmptyString(raw.quote)) return INVALID;
  const headingSlug = optNonEmptyStr(raw, "headingSlug");
  const startOffset = optNonNegInt(raw, "startOffset");
  const endOffset = optNonNegInt(raw, "endOffset");
  if (headingSlug === INVALID || startOffset === INVALID || endOffset === INVALID) return INVALID;
  const out: { quote: string; headingSlug?: string; startOffset?: number; endOffset?: number } = {
    quote: raw.quote,
  };
  assignIfDefined(out, "headingSlug", headingSlug);
  assignIfDefined(out, "startOffset", startOffset);
  assignIfDefined(out, "endOffset", endOffset);
  return out;
}

function parseReadyPayload(raw: unknown): InkadeReadyPayload | null {
  if (!isPlainRecord(raw)) return null;
  if (!isNonEmptyString(raw.version) || !isNonEmptyString(raw.currentPath)) return null;
  return { version: raw.version, currentPath: raw.currentPath };
}

function parseRouteChangedPayload(raw: unknown): InkadeRouteChangedPayload | null {
  if (!isPlainRecord(raw) || !isNonEmptyString(raw.path)) return null;
  const documentId = optStr(raw, "documentId");
  const spaceId = optStr(raw, "spaceId");
  const dailyDate = optStr(raw, "dailyDate");
  if (documentId === INVALID || spaceId === INVALID || dailyDate === INVALID) return null;
  const out: { path: string; documentId?: string; spaceId?: string; dailyDate?: string } = {
    path: raw.path,
  };
  assignIfDefined(out, "documentId", documentId);
  assignIfDefined(out, "spaceId", spaceId);
  assignIfDefined(out, "dailyDate", dailyDate);
  return out;
}

function parseStatusChangedPayload(raw: unknown): InkadeStatusChangedPayload | null {
  if (!isPlainRecord(raw)) return null;
  if (
    !isNonNegInt(raw.waitingCount) ||
    !isNonNegInt(raw.unreadDocsCount) ||
    !isNonNegInt(raw.activeToolCalls)
  ) {
    return null;
  }
  return {
    waitingCount: raw.waitingCount,
    unreadDocsCount: raw.unreadDocsCount,
    activeToolCalls: raw.activeToolCalls,
  };
}

function parseSaveStateChangedPayload(raw: unknown): InkadeSaveStateChangedPayload | null {
  if (!isPlainRecord(raw)) return null;
  if (!EMBED_SAVE_STATES.is(raw.state) || typeof raw.leaveLosesWork !== "boolean") return null;
  return { state: raw.state, leaveLosesWork: raw.leaveLosesWork };
}

function parsePlaceChangedPayload(raw: unknown): InkadePlaceChangedPayload | null {
  if (!isPlainRecord(raw)) return null;
  const documentId = optTrimmedNonEmptyStr(raw, "documentId");
  const entityType = optEntityType(raw, "entityType");
  const entityId = optTrimmedNonEmptyStr(raw, "entityId");
  const headingSlug = optTrimmedNonEmptyStr(raw, "headingSlug");
  const nodeId = optTrimmedNonEmptyStr(raw, "nodeId");
  const commentId = optTrimmedNonEmptyStr(raw, "commentId");
  if (
    documentId === INVALID ||
    entityType === INVALID ||
    entityId === INVALID ||
    headingSlug === INVALID ||
    nodeId === INVALID ||
    commentId === INVALID
  ) {
    return null;
  }
  if (!documentId && !(entityType && entityId)) return null;
  const out: {
    documentId?: string;
    entityType?: EntityType;
    entityId?: string;
    headingSlug?: string;
    nodeId?: string;
    commentId?: string;
  } = {};
  assignIfDefined(out, "documentId", documentId);
  assignIfDefined(out, "entityType", entityType);
  assignIfDefined(out, "entityId", entityId);
  assignIfDefined(out, "headingSlug", headingSlug);
  assignIfDefined(out, "nodeId", nodeId);
  assignIfDefined(out, "commentId", commentId);
  return out;
}

function parseSpawnThreadPayload(raw: unknown): InkadeRequestSpawnThreadPayload | null {
  if (!isPlainRecord(raw)) return null;
  if (!isNonEmptyString(raw.prompt) || !isNonEmptyString(raw.title)) return null;
  const documentId = optNonEmptyStr(raw, "documentId");
  const documentTitle = optNonEmptyStr(raw, "documentTitle");
  const target = optEntityRef(raw, "target");
  const entityTitle = optNonEmptyStr(raw, "entityTitle");
  const nodeId = optNullableStr(raw, "nodeId");
  const selectionAnchor = parseSelectionAnchor(raw.selectionAnchor);
  const projectRuleId = optStr(raw, "projectRuleId");
  if (
    documentId === INVALID ||
    documentTitle === INVALID ||
    target === INVALID ||
    entityTitle === INVALID ||
    nodeId === INVALID ||
    selectionAnchor === INVALID ||
    projectRuleId === INVALID
  ) {
    return null;
  }
  if (!documentId && !target) return null;
  const out: {
    documentId?: string;
    documentTitle?: string;
    target?: EmbedEntityRef;
    entityTitle?: string;
    nodeId?: string | null;
    selectionAnchor?: EmbedSelectionAnchor | null;
    prompt: string;
    title: string;
    projectRuleId?: string;
  } = { prompt: raw.prompt, title: raw.title };
  assignIfDefined(out, "documentId", documentId);
  assignIfDefined(out, "documentTitle", documentTitle);
  assignIfDefined(out, "target", target);
  assignIfDefined(out, "entityTitle", entityTitle);
  assignIfDefined(out, "nodeId", nodeId);
  assignIfDefined(out, "selectionAnchor", selectionAnchor);
  assignIfDefined(out, "projectRuleId", projectRuleId);
  return out;
}

function parseBridgeBindingRef(raw: unknown): InkadeBridgeBindingRef | null {
  if (!isPlainRecord(raw)) return null;
  if (
    !isNonEmptyString(raw.id) ||
    !isNonEmptyString(raw.adeKind) ||
    !isNonEmptyString(raw.externalThreadId) ||
    !isNonEmptyString(raw.title) ||
    !isNonEmptyString(raw.status)
  ) {
    return null;
  }
  const workspaceId = optStr(raw, "workspaceId");
  const documentId = optNonEmptyStr(raw, "documentId");
  const target = optEntityRef(raw, "target");
  const nodeId = optNullableStr(raw, "nodeId");
  const externalWorkspaceId = optNullableStr(raw, "externalWorkspaceId");
  const deepLink = optNullableStr(raw, "deepLink");
  if (
    workspaceId === INVALID ||
    documentId === INVALID ||
    target === INVALID ||
    nodeId === INVALID ||
    externalWorkspaceId === INVALID ||
    deepLink === INVALID
  ) {
    return null;
  }
  if (!documentId && !target) return null;
  const out: {
    id: string;
    workspaceId?: string;
    documentId?: string;
    target?: EmbedEntityRef;
    nodeId?: string | null;
    adeKind: string;
    externalWorkspaceId?: string | null;
    externalThreadId: string;
    deepLink?: string | null;
    title: string;
    status: string;
  } = {
    id: raw.id,
    adeKind: raw.adeKind,
    externalThreadId: raw.externalThreadId,
    title: raw.title,
    status: raw.status,
  };
  assignIfDefined(out, "workspaceId", workspaceId);
  assignIfDefined(out, "documentId", documentId);
  assignIfDefined(out, "target", target);
  assignIfDefined(out, "nodeId", nodeId);
  assignIfDefined(out, "externalWorkspaceId", externalWorkspaceId);
  assignIfDefined(out, "deepLink", deepLink);
  return out;
}

function parseOpenThreadPayload(raw: unknown): InkadeRequestOpenThreadPayload | null {
  if (!isPlainRecord(raw)) return null;
  const binding = parseBridgeBindingRef(raw.binding);
  return binding ? { binding } : null;
}

function parseCopyPayload(raw: unknown): InkadeRequestCopyPayload | null {
  if (!isPlainRecord(raw) || typeof raw.text !== "string") return null;
  return { text: raw.text };
}

function parseOpenUrlPayload(raw: unknown): InkadeRequestOpenUrlPayload | null {
  if (!isPlainRecord(raw) || typeof raw.url !== "string") return null;
  const url = raw.url.trim();
  if (url.length < 1 || url.length > 2048 || !isSafeExternalUrl(url)) return null;
  return { url };
}

function wrapOptionalRequestId<T extends string, P>(
  type: T,
  rawRequestId: Maybe<string>,
  payload: P | null,
): { protocol: typeof INKADE_EMBED_PROTOCOL; type: T; requestId?: string; payload: P } | null {
  if (rawRequestId === INVALID || payload === null) return null;
  const out: {
    protocol: typeof INKADE_EMBED_PROTOCOL;
    type: T;
    requestId?: string;
    payload: P;
  } = { protocol: INKADE_EMBED_PROTOCOL, type, payload };
  assignIfDefined(out, "requestId", rawRequestId);
  return out;
}

function wrapRequiredRequestId<T extends string, P>(
  type: T,
  rawRequestId: Maybe<string>,
  payload: P | null,
): { protocol: typeof INKADE_EMBED_PROTOCOL; type: T; requestId: string; payload: P } | null {
  if (typeof rawRequestId !== "string" || payload === null) return null;
  return { protocol: INKADE_EMBED_PROTOCOL, type, requestId: rawRequestId, payload };
}

/**
 * Zod-free strict validator for outbound `inkade.embed.v1` postMessage frames.
 * Mirrors `inkadeToHostMessageSchema` 1:1 (including trimming, unknown-key stripping,
 * required requestId rules on request variants, and `isSafeExternalUrl` enforcement).
 */
export function parseInkadeToHostMessage(raw: unknown): InkadeToHostMessage | null {
  if (!isPlainRecord(raw) || raw.protocol !== INKADE_EMBED_PROTOCOL) return null;
  const requestId = optNonEmptyStr(raw, "requestId");
  switch (raw.type) {
    case "inkade.ready":
      return wrapOptionalRequestId("inkade.ready", requestId, parseReadyPayload(raw.payload));
    case "inkade.route_changed":
      return wrapOptionalRequestId(
        "inkade.route_changed",
        requestId,
        parseRouteChangedPayload(raw.payload),
      );
    case "inkade.status_changed":
      return wrapOptionalRequestId(
        "inkade.status_changed",
        requestId,
        parseStatusChangedPayload(raw.payload),
      );
    case "inkade.save_state_changed":
      return wrapOptionalRequestId(
        "inkade.save_state_changed",
        requestId,
        parseSaveStateChangedPayload(raw.payload),
      );
    case "inkade.place_changed":
      return wrapOptionalRequestId(
        "inkade.place_changed",
        requestId,
        parsePlaceChangedPayload(raw.payload),
      );
    case "inkade.request.spawn_thread":
      return wrapRequiredRequestId(
        "inkade.request.spawn_thread",
        requestId,
        parseSpawnThreadPayload(raw.payload),
      );
    case "inkade.request.open_thread":
      return wrapRequiredRequestId(
        "inkade.request.open_thread",
        requestId,
        parseOpenThreadPayload(raw.payload),
      );
    case "inkade.request.copy":
      return wrapRequiredRequestId("inkade.request.copy", requestId, parseCopyPayload(raw.payload));
    case "inkade.request.open_url":
      return wrapRequiredRequestId(
        "inkade.request.open_url",
        requestId,
        parseOpenUrlPayload(raw.payload),
      );
    default:
      return null;
  }
}

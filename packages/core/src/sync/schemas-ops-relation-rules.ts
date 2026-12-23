import {
  ADE_THREAD_STATUSES, AGENT_ACTIVITY_KINDS, AGENT_APPROVAL_DECISIONS, AGENT_APPROVAL_RISKS,
  AGENT_PENDING_REQUEST_KINDS, AGENT_STEERING_MODES, AGENT_STEP_STATUSES, COMMENT_COLORS,
  COMMENT_STATUSES, ENTITY_LINK_REANCHOR_STATUSES, ENTITY_LINK_RELATION_KINDS,
  HUMAN_DECISION_URGENCIES, OBJECT_BLOB_ROLES, OBJECT_BLOB_SOURCES, PROPERTY_FIELD_TYPES,
  PROPERTY_NUMBER_FORMATS, PROPERTY_OPTION_COLORS, PROPERTY_SCHEMA_SCOPE_TYPES,
} from "../domain-constants-pure.ts";
import { ID_PREFIXES, type IdPrefix } from "../ids-pure.ts";
import { COMMENT_ANCHOR_KINDS } from "../types/entity-comment-pure.ts";
import { isPlainRecord } from "../utils/object.ts";
import {
  PROPERTY_KEY_RE, adeKindRule, arrayRule, boolRule, boundedIdRule, brandedIdRule, intRule,
  isPositiveInt, isoDatetimeRule, jsonRecordRule, literalSetRule, normalizedTagRule, objectRule,
  openEntityTypeRule, opt, optNull, pdfRectRule, pred, pushRuleIssue, strRule, unionRule,
  unprefixedIdRule, type FieldRule, type ObjectRuleSpec,
} from "./schemas-ops-rule-kit.ts";

function hasNonBlankString(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

const entityLinkAnchorRule = objectRule({
  strict: false,
  fields: {
    anchorText: optNull(strRule({ max: 400, label: "anchorText" })),
    contextSnippet: optNull(strRule({ max: 1000, label: "contextSnippet" })),
    lineNumber: optNull(intRule(0)),
    blockKey: optNull(strRule({ max: 200, label: "blockKey" })),
    nodeId: optNull(brandedIdRule(ID_PREFIXES.outlineNode)),
    quote: optNull(strRule({ max: 4000, label: "quote" })),
  },
});

const commentAnchorRule = objectRule({
  strict: false,
  fields: {
    quote: opt(strRule({ max: 4000, label: "quote" })),
    prefixContext: opt(strRule({ max: 1000, label: "prefixContext" })),
    suffixContext: opt(strRule({ max: 1000, label: "suffixContext" })),
    anchorStatus: opt(literalSetRule(ENTITY_LINK_REANCHOR_STATUSES, "anchorStatus")),
    headingSlug: optNull(strRule({ max: 300, label: "headingSlug" })),
    nodeId: optNull(brandedIdRule(ID_PREFIXES.outlineNode)),
    page: opt(intRule(1, 10_000)),
    rects: opt(arrayRule(pdfRectRule, { max: 50 })),
  },
});

const propertyFieldOptionRule = objectRule({
  strict: false,
  required: ["value", "label"],
  fields: {
    value: strRule({ trim: true, min: 1, max: 80, label: "option value" }),
    label: strRule({ trim: true, min: 1, max: 80, label: "option label" }),
    color: opt(literalSetRule(PROPERTY_OPTION_COLORS, "option color")),
  },
});

const propertyFieldDefaultValueRule = optNull(pred(
  (v) =>
    typeof v === "string" ||
    (typeof v === "number" && Number.isFinite(v)) ||
    typeof v === "boolean" ||
    (Array.isArray(v) && v.every((item) => typeof item === "string")),
  "Invalid property field defaultValue",
));

const propertyFieldDefinitionRule = objectRule({
  strict: false,
  required: ["key", "label", "type"],
  fields: {
    key: strRule({ trim: true, regex: PROPERTY_KEY_RE, label: "property key" }),
    label: strRule({ trim: true, min: 1, max: 80, label: "label" }),
    type: literalSetRule(PROPERTY_FIELD_TYPES, "property field type"),
    options: opt(arrayRule(propertyFieldOptionRule, { max: 100 })),
    numberFormat: opt(literalSetRule(PROPERTY_NUMBER_FORMATS, "numberFormat")),
    numberUnit: opt(strRule({ trim: true, max: 16, label: "numberUnit" })),
    defaultValue: propertyFieldDefaultValueRule,
    showInTable: opt(boolRule),
    showInCard: opt(boolRule),
    requiredByAgent: opt(boolRule),
  },
});

const propertySchemaFieldsArrayRule = arrayRule(propertyFieldDefinitionRule, {
  max: 60,
  refine: (fields, path, issues) => {
    const seen = new Set<string>();
    for (let i = 0; i < fields.length; i += 1) {
      const entry = fields[i];
      if (!isPlainRecord(entry) || typeof entry.key !== "string") continue;
      const key = entry.key.trim();
      if (seen.has(key)) {
        pushRuleIssue(issues, [...path, i, "key"], `Duplicate property schema key "${key}"`);
      }
      seen.add(key);
    }
  },
});

const agentStepItemRule = objectRule({
  strict: false,
  required: ["id", "label", "status"],
  fields: {
    id: unprefixedIdRule(120),
    label: strRule({ min: 1, max: 400, label: "label" }),
    status: literalSetRule(AGENT_STEP_STATUSES, "agent step status"),
    durationMs: optNull(intRule(0)),
    sources: opt(arrayRule(objectRule({
      strict: false,
      required: ["label"],
      fields: {
        label: strRule({ min: 1, max: 300, label: "source label" }),
        kind: opt(strRule({ min: 1, max: 64, label: "source kind" })),
      },
    }))),
  },
});

const agentActivityItemRule = objectRule({
  strict: false,
  required: ["id", "kind", "summary", "createdAt"],
  fields: {
    id: strRule({ trim: true, min: 1, max: 120, label: "activity id" }),
    kind: literalSetRule(AGENT_ACTIVITY_KINDS, "activity kind"),
    summary: strRule({ trim: true, min: 1, max: 2000, label: "summary" }),
    detail: optNull(strRule({ max: 16_000, label: "detail" })),
    createdAt: isoDatetimeRule,
    meta: opt(jsonRecordRule),
  },
});

const agentPendingApprovalRule = objectRule({
  strict: false,
  required: ["id", "action", "risk"],
  fields: {
    id: unprefixedIdRule(120),
    action: strRule({ min: 1, max: 300, label: "action" }),
    risk: literalSetRule(AGENT_APPROVAL_RISKS, "approval risk"),
    requestKind: opt(literalSetRule(AGENT_PENDING_REQUEST_KINDS, "requestKind")),
    question: opt(strRule({ trim: true, min: 1, max: 1000, label: "question" })),
    context: opt(strRule({ trim: true, max: 4000, label: "context" })),
    options: opt(arrayRule(strRule({ trim: true, min: 1, max: 200, label: "option" }), { max: 8 })),
    urgency: opt(literalSetRule(HUMAN_DECISION_URGENCIES, "urgency")),
    diffPreview: optNull(objectRule({
      strict: false,
      required: ["oldSnippet", "newSnippet"],
      fields: { oldSnippet: strRule({ label: "oldSnippet" }), newSnippet: strRule({ label: "newSnippet" }) },
    })),
    expiresAt: optNull(isoDatetimeRule),
    decision: optNull(literalSetRule(AGENT_APPROVAL_DECISIONS, "decision")),
    decisionNote: optNull(strRule({ max: 1000, label: "decisionNote" })),
    decidedAt: optNull(isoDatetimeRule),
  },
});

const agentSteeringNoteRule = objectRule({
  strict: false,
  required: ["id", "text", "mode", "createdAt"],
  fields: {
    id: unprefixedIdRule(120),
    text: strRule({ trim: true, min: 1, max: 4000, label: "text" }),
    mode: literalSetRule(AGENT_STEERING_MODES, "steering mode"),
    createdAt: isoDatetimeRule,
    deliveredAt: optNull(isoDatetimeRule),
  },
});

const threadBindingUpsertInputRule = unionRule(
  [
    objectRule({
      strict: true,
      required: ["externalThreadId", "title"],
      fields: {
        anchor: optNull(jsonRecordRule),
        adeKind: opt(adeKindRule),
        externalWorkspaceId: optNull(strRule({ min: 1, label: "externalWorkspaceId" })),
        externalThreadId: strRule({ min: 1, label: "externalThreadId" }),
        deepLink: optNull(strRule({ min: 1, label: "deepLink" })),
        title: strRule({ trim: true, min: 1, max: 300, label: "title" }),
        status: opt(literalSetRule(ADE_THREAD_STATUSES, "status")),
        runningSince: optNull(isoDatetimeRule),
        lastSummary: optNull(strRule({ label: "lastSummary" })),
        unreadResult: opt(boolRule),
        parentBindingId: optNull(brandedIdRule(ID_PREFIXES.threadBinding)),
        progressSteps: opt(arrayRule(agentStepItemRule, { max: 100 })),
        activities: opt(arrayRule(agentActivityItemRule, { max: 200 })),
        pendingApproval: optNull(agentPendingApprovalRule),
        steeringQueue: opt(arrayRule(agentSteeringNoteRule, { max: 100 })),
        leaseExpiresAt: optNull(isoDatetimeRule),
      },
    }),
    objectRule({
      strict: true,
      fields: {
        title: opt(strRule({ trim: true, min: 1, max: 300, label: "title" })),
        status: opt(literalSetRule(ADE_THREAD_STATUSES, "status")),
        runningSince: optNull(isoDatetimeRule),
        deepLink: optNull(strRule({ min: 1, label: "deepLink" })),
        lastSummary: optNull(strRule({ label: "lastSummary" })),
        unreadResult: opt(boolRule),
        lastSyncedAt: opt(isoDatetimeRule),
        parentBindingId: optNull(brandedIdRule(ID_PREFIXES.threadBinding)),
        progressSteps: opt(arrayRule(agentStepItemRule, { max: 100 })),
        activities: opt(arrayRule(agentActivityItemRule, { max: 200 })),
        appendActivity: opt(agentActivityItemRule),
        pendingApproval: optNull(agentPendingApprovalRule),
        steeringQueue: opt(arrayRule(agentSteeringNoteRule, { max: 100 })),
        lastAckAt: optNull(isoDatetimeRule),
        cancelRequestedAt: optNull(isoDatetimeRule),
        leaseExpiresAt: optNull(isoDatetimeRule),
        releasedAt: optNull(isoDatetimeRule),
      },
    }),
  ],
  "Invalid thread_binding upsert input",
);

const relationCommonHeader = (idPrefix: IdPrefix): Record<string, FieldRule> => ({
  op: pred((v) => v === "relation.mutate", "Expected relation.mutate"),
  relation: strRule({ min: 1 }),
  action: strRule({ min: 1 }),
  entityId: brandedIdRule(idPrefix),
});

export const RELATION_OP_SPECS: Readonly<Record<string, ObjectRuleSpec>> = {
  "entity_tag:attach": {
    strict: true,
    required: ["op", "relation", "action", "entityId", "targetType", "targetId", "tagKey"],
    fields: {
      ...relationCommonHeader(ID_PREFIXES.entityTag),
      spaceId: opt(brandedIdRule(ID_PREFIXES.space)),
      targetType: openEntityTypeRule,
      targetId: boundedIdRule,
      tagKey: normalizedTagRule,
    },
  },
  "entity_tag:detach": {
    strict: true,
    required: ["op", "relation", "action", "entityId", "targetType", "targetId", "tagKey"],
    fields: {
      ...relationCommonHeader(ID_PREFIXES.entityTag),
      targetType: openEntityTypeRule,
      targetId: boundedIdRule,
      tagKey: normalizedTagRule,
    },
  },
  "entity_link:create": {
    strict: true,
    required: ["op", "relation", "action", "entityId", "input"],
    fields: {
      ...relationCommonHeader(ID_PREFIXES.link),
      input: objectRule({
        strict: true,
        required: ["srcType", "srcId", "dstType"],
        fields: {
          srcType: openEntityTypeRule,
          srcId: boundedIdRule,
          dstType: openEntityTypeRule,
          dstId: optNull(boundedIdRule),
          dstUnresolvedKey: optNull(strRule({ trim: true, min: 1, max: 300, label: "dstUnresolvedKey" })),
          relationKind: opt(literalSetRule(ENTITY_LINK_RELATION_KINDS, "relationKind")),
          anchor: optNull(entityLinkAnchorRule),
        },
        refine: (obj, path, issues) => {
          if (!hasNonBlankString(obj.dstId) && !hasNonBlankString(obj.dstUnresolvedKey)) {
            pushRuleIssue(issues, [...path, "dstId"], "Either dstId or dstUnresolvedKey must be provided");
          }
        },
      }),
    },
  },
  "entity_link:update": {
    strict: true,
    required: ["op", "relation", "action", "entityId", "patch"],
    fields: {
      ...relationCommonHeader(ID_PREFIXES.link),
      expectedVersion: opt(pred(isPositiveInt, "expectedVersion must be a positive integer")),
      patch: objectRule({
        strict: true,
        fields: {
          dstId: optNull(boundedIdRule),
          dstUnresolvedKey: optNull(strRule({ trim: true, min: 1, max: 300, label: "dstUnresolvedKey" })),
          relationKind: opt(literalSetRule(ENTITY_LINK_RELATION_KINDS, "relationKind")),
          anchor: optNull(entityLinkAnchorRule),
          reanchorStatus: opt(literalSetRule(ENTITY_LINK_REANCHOR_STATUSES, "reanchorStatus")),
          expectedVersion: opt(pred(isPositiveInt, "expectedVersion must be a positive integer")),
        },
      }),
    },
  },
  "entity_link:delete": {
    strict: true,
    required: ["op", "relation", "action", "entityId"],
    fields: relationCommonHeader(ID_PREFIXES.link),
  },
  "entity_comment:create": {
    strict: true,
    required: ["op", "relation", "action", "entityId", "targetType", "targetId", "input"],
    fields: {
      ...relationCommonHeader(ID_PREFIXES.entityComment),
      targetType: openEntityTypeRule,
      targetId: boundedIdRule,
      spaceId: opt(brandedIdRule(ID_PREFIXES.space)),
      input: objectRule({
        strict: true,
        required: ["targetType", "targetId"],
        fields: {
          targetType: openEntityTypeRule,
          targetId: boundedIdRule,
          parentId: optNull(brandedIdRule(ID_PREFIXES.entityComment)),
          anchorKind: opt(literalSetRule(COMMENT_ANCHOR_KINDS, "anchorKind")),
          color: opt(literalSetRule(COMMENT_COLORS, "color")),
          anchor: optNull(commentAnchorRule),
          bodyMarkdown: opt(strRule({ max: 20_000, label: "bodyMarkdown" })),
          bindingId: optNull(brandedIdRule(ID_PREFIXES.threadBinding)),
          bridgeSessionId: optNull(brandedIdRule(ID_PREFIXES.bridgeSession)),
        },
        refine: (data, path, issues) => {
          const kind = data.anchorKind === undefined ? COMMENT_ANCHOR_KINDS.byKey.Entity : data.anchorKind;
          const anchor = isPlainRecord(data.anchor) ? data.anchor : undefined;
          if (kind === COMMENT_ANCHOR_KINDS.byKey.TextQuote) {
            if (!hasNonBlankString(anchor?.quote)) {
              pushRuleIssue(issues, [...path, "anchor", "quote"], "anchor.quote is required when anchorKind is 'text_quote'");
            }
          } else if (kind === COMMENT_ANCHOR_KINDS.byKey.PdfRegion) {
            if (anchor?.page === undefined || !Array.isArray(anchor.rects) || anchor.rects.length === 0) {
              pushRuleIssue(issues, [...path, "anchor"], "anchor.page and anchor.rects are required when anchorKind is 'pdf_region'");
            }
          } else if (kind === COMMENT_ANCHOR_KINDS.byKey.Entity && !hasNonBlankString(data.bodyMarkdown)) {
            pushRuleIssue(issues, [...path, "bodyMarkdown"], "bodyMarkdown is required when anchorKind is 'entity'");
          }
        },
      }),
    },
  },
  "entity_comment:update": {
    strict: true,
    required: ["op", "relation", "action", "entityId", "patch"],
    fields: {
      ...relationCommonHeader(ID_PREFIXES.entityComment),
      expectedVersion: opt(pred(isPositiveInt, "expectedVersion must be a positive integer")),
      patch: objectRule({
        strict: true,
        fields: {
          color: opt(literalSetRule(COMMENT_COLORS, "color")),
          anchor: optNull(commentAnchorRule),
          bodyMarkdown: opt(strRule({ max: 20_000, label: "bodyMarkdown" })),
          status: opt(literalSetRule(COMMENT_STATUSES, "status")),
          bindingId: optNull(brandedIdRule(ID_PREFIXES.threadBinding)),
          expectedVersion: opt(pred(isPositiveInt, "expectedVersion must be a positive integer")),
        },
      }),
    },
  },
  "entity_comment:delete": {
    strict: true,
    required: ["op", "relation", "action", "entityId"],
    fields: relationCommonHeader(ID_PREFIXES.entityComment),
  },
  "object_blob:bind": {
    strict: true,
    required: ["op", "relation", "action", "entityId", "blobId", "targetType", "targetId", "role"],
    fields: {
      ...relationCommonHeader(ID_PREFIXES.entityAttachment),
      blobId: brandedIdRule(ID_PREFIXES.attachment),
      targetType: openEntityTypeRule,
      targetId: boundedIdRule,
      role: literalSetRule(OBJECT_BLOB_ROLES, "object blob role"),
      source: opt(literalSetRule(OBJECT_BLOB_SOURCES, "object blob source")),
      sourceRefId: opt(strRule({ trim: true, max: 160, label: "sourceRefId" })),
    },
  },
  "object_blob:unbind": {
    strict: true,
    required: ["op", "relation", "action", "entityId", "blobId", "targetType", "targetId"],
    fields: {
      ...relationCommonHeader(ID_PREFIXES.entityAttachment),
      blobId: brandedIdRule(ID_PREFIXES.attachment),
      targetType: openEntityTypeRule,
      targetId: boundedIdRule,
      role: opt(literalSetRule(OBJECT_BLOB_ROLES, "object blob role")),
      sourceRefId: opt(strRule({ trim: true, max: 160, label: "sourceRefId" })),
    },
  },
  "entity_property_schema:upsert": {
    strict: true,
    required: ["op", "relation", "action", "entityId", "entityType", "scopeType", "fields"],
    fields: {
      ...relationCommonHeader(ID_PREFIXES.entityPropertySchema),
      entityType: openEntityTypeRule,
      scopeType: literalSetRule(PROPERTY_SCHEMA_SCOPE_TYPES, "scopeType"),
      scopeId: optNull(strRule({ trim: true, min: 1, max: 128, label: "scopeId" })),
      fields: propertySchemaFieldsArrayRule,
    },
  },
  "entity_property_schema:delete": {
    strict: true,
    required: ["op", "relation", "action", "entityId"],
    fields: relationCommonHeader(ID_PREFIXES.entityPropertySchema),
  },
  "thread_binding:upsert": {
    strict: true,
    required: ["op", "relation", "action", "entityId", "targetType", "targetId", "input"],
    fields: {
      ...relationCommonHeader(ID_PREFIXES.threadBinding),
      targetType: openEntityTypeRule,
      targetId: boundedIdRule,
      spaceId: opt(brandedIdRule(ID_PREFIXES.space)),
      input: threadBindingUpsertInputRule,
    },
  },
  "thread_binding:delete": {
    strict: true,
    required: ["op", "relation", "action", "entityId"],
    fields: {
      ...relationCommonHeader(ID_PREFIXES.threadBinding),
      targetType: opt(openEntityTypeRule),
      targetId: opt(boundedIdRule),
    },
  },
};

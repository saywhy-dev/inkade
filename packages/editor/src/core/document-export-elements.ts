import type {
  InkadeArtifactFencePayload,
  InkadePendingPayload,
  InkadeTaskFencePayload,
} from "@inkade/core";
import { t as translate } from "@inkade/i18n";
import type { Element } from "hast";
import { INKADE_PENDING_STATUSES } from "@inkade/core/editor-lite";

export function buildPendingExportElement(parsed: InkadePendingPayload): Element {
  const badgeText =
    parsed.status === INKADE_PENDING_STATUSES.byKey.Error
      ? translate("inkadePending.badgeError")
      : parsed.status === INKADE_PENDING_STATUSES.byKey.Queued
        ? translate("inkadePending.badgeQueued")
        : translate("inkadePending.exportBadge");
  const labelText = parsed.label || translate("inkadePending.defaultLabel");
  return {
    type: "element",
    tagName: "div",
    properties: {
      className: ["inkade-pending-card"],
      ...(parsed.id ? { "data-pending-id": parsed.id } : {}),
      "data-pending-status": parsed.status,
    },
    children: [
      {
        type: "element",
        tagName: "div",
        properties: { className: ["inkade-pending-header"] },
        children: [
          {
            type: "element",
            tagName: "span",
            properties: { className: ["inkade-pending-badge"] },
            children: [{ type: "text", value: badgeText }],
          },
          ...(parsed.id
            ? [
                {
                  type: "element",
                  tagName: "span",
                  properties: { className: ["inkade-pending-id"] },
                  children: [{ type: "text", value: parsed.id }],
                } satisfies Element,
              ]
            : []),
        ],
      },
      {
        type: "element",
        tagName: "div",
        properties: { className: ["inkade-pending-label"] },
        children: [{ type: "text", value: labelText }],
      },
    ],
  };
}

export function buildArtifactExportElement(parsed: InkadeArtifactFencePayload): Element {
  const badgeText = translate("inkadeArtifact.fallbackBadge");
  const labelText = parsed.title || translate("inkadeArtifact.titleFallback");
  return {
    type: "element",
    tagName: "div",
    properties: {
      className: ["inkade-pending-card"],
      ...(parsed.id ? { "data-artifact-id": parsed.id } : {}),
    },
    children: [
      {
        type: "element",
        tagName: "div",
        properties: { className: ["inkade-pending-header"] },
        children: [
          {
            type: "element",
            tagName: "span",
            properties: { className: ["inkade-pending-badge"] },
            children: [{ type: "text", value: badgeText }],
          },
          ...(parsed.id
            ? [
                {
                  type: "element",
                  tagName: "span",
                  properties: { className: ["inkade-pending-id"] },
                  children: [{ type: "text", value: parsed.id }],
                } satisfies Element,
              ]
            : []),
        ],
      },
      {
        type: "element",
        tagName: "div",
        properties: { className: ["inkade-pending-label"] },
        children: [{ type: "text", value: labelText }],
      },
    ],
  };
}

export function buildTaskExportElement(parsed: InkadeTaskFencePayload): Element {
  const badgeText = translate("editor.inkadeTaskBadge");
  const labelText = parsed.title || parsed.id || translate("editor.inkadeTaskDraftTitle");
  return {
    type: "element",
    tagName: "div",
    properties: {
      className: ["inkade-pending-card"],
      ...(parsed.id ? { "data-task-id": parsed.id } : {}),
    },
    children: [
      {
        type: "element",
        tagName: "div",
        properties: { className: ["inkade-pending-header"] },
        children: [
          {
            type: "element",
            tagName: "span",
            properties: { className: ["inkade-pending-badge"] },
            children: [{ type: "text", value: badgeText }],
          },
          ...(parsed.id
            ? [
                {
                  type: "element",
                  tagName: "span",
                  properties: { className: ["inkade-pending-id"] },
                  children: [{ type: "text", value: parsed.id }],
                } satisfies Element,
              ]
            : []),
        ],
      },
      {
        type: "element",
        tagName: "div",
        properties: { className: ["inkade-pending-label"] },
        children: [{ type: "text", value: labelText }],
      },
    ],
  };
}

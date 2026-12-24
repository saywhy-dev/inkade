"use client";

import { asOutlineNodeId } from "@inkade/core/pure";
import type {
  AdeThreadBinding,
  DocumentId,
  OutlineNode,
  OutlineNodeId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { BotIcon, CalendarAddIcon, RepeatIcon } from "@inkade/ui/icons";
import type React from "react";
import { Badge } from "@inkade/ui";
import { AdeThreadChip } from "../../core/AdeThreadChip.tsx";
import { EditorPortal } from "../../core/EditorPortal.tsx";
import { resolveOutlineNodeMetaViewModel } from "./outline-meta-view-model.ts";

export interface OutlineMetaPortalsProps {
  readonly metaSlotEntries: ReadonlyArray<{ readonly nodeId: string; readonly el: HTMLElement }>;
  readonly activeById: ReadonlyMap<OutlineNodeId, OutlineNode>;
  readonly bindingsByNode: ReadonlyMap<OutlineNodeId, readonly AdeThreadBinding[]>;
  readonly rolloverDocDatesById?: ReadonlyMap<DocumentId, string> | undefined;
  readonly onFocusNode: (nodeId: OutlineNodeId) => void;
  readonly onOpenDate?: ((date: string) => void) | undefined;
  readonly onOpenDocument?: ((docIdOrSlug: string) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onUnbindBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onOpenMirroredSource?: ((mirrorOfNodeId: OutlineNodeId) => void) | undefined;
}

export function OutlineMetaPortals({
  metaSlotEntries,
  activeById,
  bindingsByNode,
  rolloverDocDatesById,
  onFocusNode,
  onOpenDate,
  onOpenDocument,
  onOpenBinding,
  onMarkBindingRead,
  onUnbindBinding,
  onOpenMirroredSource,
}: OutlineMetaPortalsProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <>
      {metaSlotEntries.map(({ nodeId, el }) => {
        const persistedNodeId = nodeId ? asOutlineNodeId(nodeId) : null;
        const node = persistedNodeId ? activeById.get(persistedNodeId) : undefined;
        const vm = resolveOutlineNodeMetaViewModel(
          {
            nodeId: persistedNodeId,
            authorType: node?.authorType ?? "human",
            sourceBindingId: node?.sourceBindingId ?? null,
            mirrorOfNodeId: node?.mirrorOfNodeId ?? null,
            rolledOverToDocId: node?.rolledOverToDocId ?? null,
          },
          activeById,
          bindingsByNode,
          rolloverDocDatesById,
        );

        return (
          <EditorPortal anchor={el} container={el} key={nodeId}>
            <div
              className="my-0.5 flex flex-wrap items-center gap-1.5 select-none"
              contentEditable={false}
            >
            {vm.showAgentBadge && (
              <Badge data-testid="outline-agent-badge" size="sm" variant="info">
                <BotIcon className="size-3" />
                {t("common.actorAgent")}
              </Badge>
            )}
            {vm.mirrorOfNodeId && (
              <button
                className="inline-flex h-[var(--inkade-pill-h-compact)] max-w-xs cursor-pointer items-center gap-1 rounded-[var(--nest-radius,var(--pill-radius))] border border-dashed border-info-border bg-transparent px-1.5 text-[length:var(--inkade-pill-text)] font-medium text-info-text transition-colors hover:bg-info-subtle focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)]"
                onClick={() => {
                  if (vm.mirroredNode) {
                    onFocusNode(vm.mirroredNode.id);
                  } else if (vm.mirrorOfNodeId) {
                    onOpenMirroredSource?.(vm.mirrorOfNodeId);
                  }
                }}
                title={t("mirrorNode.mirrorBadgeTooltip")}
                type="button"
              >
                <RepeatIcon className="size-3 text-info-text" />
                <span>{t("mirrorNode.mirrorBadgeLabel")}</span>
                <span aria-hidden="true" className="opacity-50">
                  ·
                </span>
                {vm.mirroredNode ? (
                  <span className="truncate opacity-80">
                    {vm.mirroredNode.contentText || vm.mirroredNode.contentMarkdown}
                  </span>
                ) : (
                  <span className="opacity-80">{t("mirrorNode.openSourceDocLabel")}</span>
                )}
              </button>
            )}
            {vm.mirrorCount > 0 && (
              <Badge
                className="font-mono text-[10.5px] tabular-nums"
                data-slot="outline-mirror-count"
                size="sm"
                title={t("outline.mirrorCountTitle", { count: vm.mirrorCount })}
                variant="outline"
              >
                <RepeatIcon className="size-3 text-info-text" />
                <span>{t("outline.mirrorCountBadge", { count: vm.mirrorCount })}</span>
              </Badge>
            )}
            {vm.rolledOverToDocId && (
              <button
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-warning-border bg-warning-subtle px-2 py-0.5 text-[11px] font-medium text-warning-text transition-colors hover:bg-warning/18 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)]"
                onClick={() => {
                  if (vm.rolloverDate && onOpenDate) {
                    onOpenDate(vm.rolloverDate);
                  } else if (vm.rolledOverToDocId && onOpenDocument) {
                    onOpenDocument(vm.rolledOverToDocId);
                  }
                }}
                type="button"
              >
                <CalendarAddIcon className="size-3" />
                <span>
                  {vm.rolloverDate
                    ? t("outline.deferredToDateBadge", { date: vm.rolloverDate })
                    : t("daily.rolledOverBadge")}
                </span>
              </button>
            )}
            {vm.bindings.map((binding) => (
              <AdeThreadChip
                binding={binding}
                key={binding.id}
                onMarkRead={onMarkBindingRead}
                onOpenInAde={onOpenBinding}
                onUnbind={onUnbindBinding}
              />
            ))}
          </div>
          </EditorPortal>
        );
      })}
    </>
  );
}

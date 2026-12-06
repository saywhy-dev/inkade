"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import {
  Input,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "@inkade/ui";
import type { Editor } from "@tiptap/react";
import type React from "react";
import { Fragment } from "react";
import {
  BLOCK_ACTION_DESCRIPTORS,
  BLOCK_TURN_INTO_OPTIONS,
  type BlockHandleActionId,
} from "../../core/editor-actions.ts";
import {
  buildExtractedBlockPayload,
  copyBlockTextAtTarget,
  deleteBlockAtTarget,
  duplicateBlockAtTarget,
  insertBlockBelowTarget,
  moveBlockDirection,
  turnBlockIntoAtTarget,
  type DragBlockTarget,
} from "./drag-handle-actions.ts";

export interface DragHandleActionMenuProps {
  readonly editor: Editor;
  readonly activeTarget: DragBlockTarget | null;
  readonly canTurnBlockInto: boolean;
  readonly actionFilter: string;
  readonly onChangeFilter: (value: string) => void;
  readonly onCloseMenu: () => void;
  readonly onExtractBlockToDocument?:
    | ((payload: {
        readonly markdown: string;
        readonly titleHint: string;
        readonly replaceRange?: { readonly from: number; readonly to: number } | undefined;
      }) => void)
    | undefined;
}

export function DragHandleActionMenu({
  editor,
  activeTarget,
  canTurnBlockInto,
  actionFilter,
  onChangeFilter,
  onCloseMenu,
  onExtractBlockToDocument,
}: DragHandleActionMenuProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const normalizedFilter = actionFilter.trim().toLowerCase();

  const visibleDescriptors = BLOCK_ACTION_DESCRIPTORS.filter((descriptor) => {
    if (descriptor.id === "turnInto" && !canTurnBlockInto) return false;
    if (descriptor.id === "extract" && !onExtractBlockToDocument) return false;
    if (!normalizedFilter) return true;
    return (
      t(descriptor.labelKey).toLowerCase().includes(normalizedFilter) ||
      descriptor.keywords.toLowerCase().includes(normalizedFilter)
    );
  });

  const handleAction = (id: BlockHandleActionId): void => {
    if (!activeTarget) return;
    switch (id) {
      case "moveUp":
        moveBlockDirection(editor, activeTarget, "up");
        return;
      case "moveDown":
        moveBlockDirection(editor, activeTarget, "down");
        return;
      case "calloutBelow":
        insertBlockBelowTarget(editor, activeTarget, {
          type: "inkadeCallout",
          attrs: { kind: "note" },
          content: [{ type: "paragraph" }],
        });
        return;
      case "toggleBelow":
        insertBlockBelowTarget(editor, activeTarget, {
          type: "inkadeToggle",
          attrs: { summary: "", open: true },
          content: [{ type: "paragraph" }],
        });
        return;
      case "duplicate":
        duplicateBlockAtTarget(editor, activeTarget);
        return;
      case "copyText":
        copyBlockTextAtTarget(editor, activeTarget);
        return;
      case "extract": {
        if (!onExtractBlockToDocument) return;
        const payload = buildExtractedBlockPayload(editor, activeTarget);
        onCloseMenu();
        if (payload) onExtractBlockToDocument(payload);
        return;
      }
      case "delete":
        deleteBlockAtTarget(editor, activeTarget);
        return;
      case "turnInto":
        return;
    }
  };

  const hasMoveActions = visibleDescriptors.some(
    (d) => d.id === "moveUp" || d.id === "moveDown",
  );
  const lastMoveId = visibleDescriptors
    .filter((d) => d.id === "moveUp" || d.id === "moveDown")
    .at(-1)?.id;

  return (
    <MenuPopup align="start">
      <div className="p-1.5 pb-1">
        <Input
          className="h-7 text-xs"
          onChange={(e) => onChangeFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Escape") e.stopPropagation();
          }}
          placeholder={t("editor.filterActionsPlaceholder")}
          size="sm"
          value={actionFilter}
        />
      </div>

      {visibleDescriptors.length === 0 ? (
        <div className="px-2.5 py-2 text-xs text-muted-foreground">
          {t("editor.noMatchingActions")}
        </div>
      ) : (
        visibleDescriptors.map((descriptor) => {
          const Icon = descriptor.icon;
          if (descriptor.id === "turnInto") {
            return (
              <MenuSub key={descriptor.id}>
                <MenuSubTrigger>
                  <Icon />
                  {t(descriptor.labelKey)}
                </MenuSubTrigger>
                <MenuSubPopup>
                  {BLOCK_TURN_INTO_OPTIONS.map((option) => {
                    const OptionIcon = option.icon;
                    return (
                      <MenuItem
                        key={option.target}
                        onClick={() => {
                          if (activeTarget) turnBlockIntoAtTarget(editor, activeTarget, option.target);
                        }}
                      >
                        <OptionIcon />
                        {t(option.menuLabelKey)}
                      </MenuItem>
                    );
                  })}
                </MenuSubPopup>
              </MenuSub>
            );
          }

          return (
            <Fragment key={descriptor.id}>
              {descriptor.id === "delete" && <MenuSeparator />}
              <MenuItem
                onClick={() => handleAction(descriptor.id)}
                variant={descriptor.variant}
              >
                <Icon />
                {t(descriptor.labelKey)}
              </MenuItem>
              {hasMoveActions && descriptor.id === lastMoveId && <MenuSeparator />}
            </Fragment>
          );
        })
      )}
    </MenuPopup>
  );
}

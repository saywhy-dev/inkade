import type { PropertyFieldDefinition, Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@inkade/ui";
import { BookmarkPlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { BOARD_GROUP_SPACE_FIELD } from "../library-board-columns.ts";

export interface LibraryBoardToolbarProps {
  readonly isReadOnly: boolean;
  readonly activeSpace: Space | null;
  readonly selectFields: readonly PropertyFieldDefinition[];
  readonly effectiveGroupField: string;
  readonly activeFieldDef: PropertyFieldDefinition | null;
  readonly savingView: boolean;
  readonly onChangeGroupField: (field: string) => void;
  readonly onSaveAsView: () => void;
}

function resolveGroupByDisplayLabel(
  effectiveGroupField: string,
  activeFieldDef: PropertyFieldDefinition | null,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (effectiveGroupField === BOARD_GROUP_SPACE_FIELD) return t("library.boardGroupBySpace");
  if (effectiveGroupField === "priority") return t("library.groupByPriority");
  return activeFieldDef?.label ?? effectiveGroupField;
}

/**
 * Board header: group-by picker plus `Save as view`. Read-only surfaces hide the save affordance
 * instead of disabling it, so the board still reads as a complete surface.
 */
export function LibraryBoardToolbar({
  isReadOnly,
  activeSpace,
  selectFields,
  effectiveGroupField,
  activeFieldDef,
  savingView,
  onChangeGroupField,
  onSaveAsView,
}: LibraryBoardToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/25 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          {t("board.groupByFieldLabel")}
        </span>
        <Select<string>
          onValueChange={(val) => {
            if (val) onChangeGroupField(val);
          }}
          value={effectiveGroupField}
        >
          <SelectTrigger className="w-44" size="sm">
            <SelectValue>
              {resolveGroupByDisplayLabel(effectiveGroupField, activeFieldDef, t)}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value={BOARD_GROUP_SPACE_FIELD}>
              {t("library.boardGroupBySpace")}
            </SelectItem>
            <SelectItem value="priority">{t("library.groupByPriority")}</SelectItem>
            {selectFields.map((field) => (
              <SelectItem key={field.key} value={field.key}>
                {field.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>

        {selectFields.length === 0 && effectiveGroupField !== BOARD_GROUP_SPACE_FIELD && (
          <span className="text-[11px] text-muted-foreground">
            {activeSpace ? t("board.noSelectFieldDesc") : t("board.noSelectFieldNoSpaceDesc")}
          </span>
        )}
      </div>

      {!isReadOnly && (
        <Button loading={savingView} onClick={onSaveAsView} size="xs" type="button" variant="outline">
          <BookmarkPlusIcon className="size-3.5" />
          <span>{t("board.saveAsViewButton")}</span>
        </Button>
      )}
    </div>
  );
}

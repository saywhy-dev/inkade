import type { Space } from "@inkade/core";
import { Checkbox, ScrollArea, SpaceIcon } from "@inkade/ui";
import type React from "react";

export interface SpacePermissionChecklistProps {
  readonly label: string;
  readonly spaces: readonly Space[];
  readonly selectedIds: readonly string[];
  readonly onChange: (nextIds: string[]) => void;
}

export function SpacePermissionChecklist({
  label,
  spaces,
  selectedIds,
  onChange,
}: SpacePermissionChecklistProps): React.ReactElement {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium">{label}</span>
      <div className="overflow-hidden rounded-lg border">
        <ScrollArea
          className="max-h-36"
          contentClassName="flex flex-col gap-1.5 p-2"
          lockAxis="x"
          scrollbarGutter="auto"
          viewportClassName="max-h-36"
        >
          {spaces.map((space) => (
            <label className="flex cursor-pointer items-center gap-2 text-xs" key={space.id}>
              <Checkbox
                checked={selectedIds.includes(space.id)}
                onCheckedChange={(checked) =>
                  onChange(
                    checked
                      ? [...selectedIds, space.id]
                      : selectedIds.filter((id) => id !== space.id),
                  )
                }
              />
              <SpaceIcon color={space.color} icon={space.icon} size="xs" />
              <span>{space.name}</span>
            </label>
          ))}
        </ScrollArea>
      </div>
    </div>
  );
}

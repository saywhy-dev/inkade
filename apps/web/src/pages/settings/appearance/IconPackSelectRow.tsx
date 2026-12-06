import { IconPackSelectControl } from "@inkade/ui/appearance";
import type React from "react";
import { useIconPackPreference } from "../../../features/shell/preferences-store.ts";
import { useHighlightedSettingId } from "../settings-search-context.tsx";

export interface IconPackSelectRowProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function IconPackSelectRow({
  open,
  onOpenChange,
}: IconPackSelectRowProps): React.ReactElement {
  const highlightedSettingId = useHighlightedSettingId();
  const {
    iconPackPreference,
    previewIconPackPreference,
    recommendedIconPackId,
    setIconPackPreference,
    setPreviewIconPackPreference,
  } = useIconPackPreference();

  return (
    <IconPackSelectControl
      highlighted={highlightedSettingId === "icon-pack"}
      onChange={setIconPackPreference}
      onOpenChange={onOpenChange}
      onPreviewChange={setPreviewIconPackPreference}
      open={open}
      previewValue={previewIconPackPreference}
      recommendedPackId={recommendedIconPackId}
      value={iconPackPreference}
    />
  );
}

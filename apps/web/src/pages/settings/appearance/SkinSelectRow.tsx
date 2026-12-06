import { SkinSelectControl } from "@inkade/ui/appearance";
import type React from "react";
import { useIconPackPreference, useUiSkinId } from "../../../features/shell/preferences-store.ts";
import { useHighlightedSettingId } from "../settings-search-context.tsx";

export interface SkinSelectRowProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function SkinSelectRow({ open, onOpenChange }: SkinSelectRowProps): React.ReactElement {
  const highlightedSettingId = useHighlightedSettingId();
  const { uiSkinId, previewUiSkinId, setUiSkinId, setPreviewUiSkinId } = useUiSkinId();
  const { iconPackPreference } = useIconPackPreference();

  return (
    <SkinSelectControl
      highlighted={highlightedSettingId === "ui-skin"}
      iconPackPreference={iconPackPreference}
      onChange={setUiSkinId}
      onOpenChange={onOpenChange}
      onPreviewChange={setPreviewUiSkinId}
      open={open}
      previewValue={previewUiSkinId}
      value={uiSkinId}
    />
  );
}

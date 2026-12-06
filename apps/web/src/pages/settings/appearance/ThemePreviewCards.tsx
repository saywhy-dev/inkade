import {
  AccentPresetControl,
  ShellStyleControl,
  SurfaceThemeControl,
} from "@inkade/ui/appearance";
import type React from "react";
import {
  useAccentPreset,
  useMotionProfile,
  useShellStyle,
  useSurfaceTheme,
} from "../../../features/shell/preferences-store.ts";
import { useHighlightedSettingId } from "../settings-search-context.tsx";

export function ShellStyleSettingCard(): React.ReactElement {
  const highlightedSettingId = useHighlightedSettingId();
  const { shellStyle, setShellStyle } = useShellStyle();

  return (
    <ShellStyleControl
      highlighted={highlightedSettingId === "shell-style"}
      onChange={setShellStyle}
      value={shellStyle}
    />
  );
}

export function SurfaceThemeSettingCard(): React.ReactElement {
  const highlightedSettingId = useHighlightedSettingId();
  const { surfaceTheme, setSurfaceTheme } = useSurfaceTheme();
  const { motionProfile } = useMotionProfile();

  return (
    <SurfaceThemeControl
      highlighted={highlightedSettingId === "surface-theme"}
      motionProfile={motionProfile}
      onChange={(next) => {
        if (next !== "system") setSurfaceTheme(next);
      }}
      value={surfaceTheme}
    />
  );
}

export function AccentPresetSettingCard(): React.ReactElement {
  const highlightedSettingId = useHighlightedSettingId();
  const { accent, setAccent } = useAccentPreset();

  return (
    <AccentPresetControl
      highlighted={highlightedSettingId === "accent-preset"}
      onChange={setAccent}
      value={accent}
    />
  );
}

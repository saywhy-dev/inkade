import { KbdChordGroup } from "@inkade/ui";
import {
  detectPlatform,
  resolvePlatformHotkey,
  useDefaultHotkeysOptions,
  useFormatForDisplay,
  type AppHotkeyBinding,
  type Hotkey,
} from "@tanstack/react-hotkeys";
import type React from "react";
import { Fragment } from "react";

export function HotkeyChordDisplay({
  hotkey,
  literal,
  size = "sm",
  className,
}: {
  readonly hotkey?: AppHotkeyBinding | undefined;
  readonly literal?: string | undefined;
  readonly size?: "sm" | "default" | "lg" | undefined;
  readonly className?: string | undefined;
}): React.ReactElement | null {
  const formatForDisplay = useFormatForDisplay();
  const { platform: providerPlatform } = useDefaultHotkeysOptions();
  const platform = providerPlatform ?? detectPlatform();
  const isMac = platform === "mac";

  if (literal) {
    return <KbdChordGroup className={className} chord={literal} separator={isMac ? null : "+"} size={size} />;
  }
  const resolved: Hotkey | null = hotkey ? resolvePlatformHotkey(hotkey, platform) : null;
  if (!resolved) return null;

  const formatted = formatForDisplay(resolved, { parts: true });
  if (Array.isArray(formatted) && formatted.length > 0 && Array.isArray(formatted[0])) {
    const steps = formatted as string[][];
    return (
      <span className={className ?? "inline-flex items-center gap-1"}>
        {steps.map((stepKeys, stepIndex) => (
          <Fragment key={`${stepKeys.join("-")}-${stepIndex}`}>
            {stepIndex > 0 ? <span aria-hidden="true" className="text-[11px] text-muted-foreground"> </span> : null}
            <KbdChordGroup className="gap-0.5" keys={stepKeys} separator={isMac ? null : "+"} size={size} />
          </Fragment>
        ))}
      </span>
    );
  }
  const keys = Array.isArray(formatted) ? (formatted as string[]) : [String(formatted)];
  return <KbdChordGroup className={className} keys={keys} separator={isMac ? null : "+"} size={size} />;
}

export function useShortcutDisplayFormatter(): (hotkey: AppHotkeyBinding | undefined) => string {
  const formatForDisplay = useFormatForDisplay();
  const { platform: providerPlatform } = useDefaultHotkeysOptions();
  const platform = providerPlatform ?? detectPlatform();
  return (hotkey) => {
    const resolved = hotkey ? resolvePlatformHotkey(hotkey, platform) : null;
    if (!resolved) return "";
    return formatForDisplay(resolved, {
      separatorToken: platform === "mac" ? "" : "+",
    });
  };
}

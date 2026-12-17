import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Card, Separator } from "@inkade/ui/primitives";
import { KbdChordGroup } from "@inkade/ui/composites";
import { ExternalLinkIcon, KeyboardIcon } from "@inkade/ui/icons";
import React, { useEffect, useState } from "react";
import { EXTENSION_COMMAND_SPECS } from "../shared/extension-manifest-meta.ts";
import { getWebExt } from "../shared/webext.ts";

function isFirefoxRuntime(): boolean {
  try {
    const extUrl = getWebExt()?.runtime?.getURL?.("") ?? "";
    if (extUrl.startsWith("moz-extension://")) return true;
  } catch (err) {
    console.debug("[Inkade Clipper] runtime URL probe failed; falling back to user agent:", err);
  }
  return typeof navigator !== "undefined" && /firefox/i.test(navigator.userAgent);
}

function isMacPlatform(): boolean {
  return typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
}

function resolveDisplayShortcut(live: string | undefined, fallback: string): string {
  if (live !== undefined) return live;
  if (!fallback.includes(" / ")) return fallback;
  const [macChord, otherChord] = fallback.split(" / ");
  return (isMacPlatform() ? macChord : otherChord)?.trim() || fallback;
}

export function ShortcutsPanel() {
  const { t } = useInkadeTranslation();
  const [liveShortcuts, setLiveShortcuts] = useState<Record<string, string>>({});
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => {
    const ext = getWebExt();
    if (!ext?.commands?.getAll) return;
    void ext.commands
      .getAll()
      .then((list) => {
        const next: Record<string, string> = {};
        for (const cmd of list) {
          if (cmd.name) {
            next[cmd.name] = cmd.shortcut ?? "";
          }
        }
        setLiveShortcuts(next);
      })
      .catch((err) => {
        console.warn("[Inkade Clipper] Failed to load keyboard shortcuts:", err);
      });
  }, []);

  const handleOpenBrowserShortcuts = async () => {
    setHint(null);
    if (isFirefoxRuntime()) {
      setHint(t("clipper.shortcutsManualHint"));
      return;
    }
    const ext = getWebExt();
    try {
      if (ext?.tabs?.create) {
        await ext.tabs.create({ url: "chrome://extensions/shortcuts" });
        return;
      }
    } catch (err) {
      console.warn("[Inkade Clipper] failed to open browser shortcuts page:", err);
    }
    try {
      await navigator.clipboard?.writeText("chrome://extensions/shortcuts");
    } catch (err) {
      console.warn("[Inkade Clipper] failed to copy browser shortcuts URL:", err);
    }
    setHint(t("clipper.shortcutsManualHint"));
  };

  return (
    <Card className="gap-3 rounded-lg px-4 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h2 className="m-0 inline-flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
            <KeyboardIcon className="size-3.5 text-muted-foreground" />
            <span>{t("clipper.shortcutsTitle")}</span>
          </h2>
          <span className="text-xs text-muted-foreground">{t("clipper.shortcutsDesc")}</span>
        </div>
        <Button onClick={() => void handleOpenBrowserShortcuts()} size="xs" variant="outline">
          <ExternalLinkIcon className="size-3" />
          <span>{t("clipper.shortcutsCustomizeBtn")}</span>
        </Button>
      </div>

      <div className="flex flex-col gap-1.5">
        {EXTENSION_COMMAND_SPECS.map((item, idx) => {
          const shortcut = resolveDisplayShortcut(
            item.name in liveShortcuts ? liveShortcuts[item.name] : undefined,
            item.fallbackShortcut,
          );
          return (
            <React.Fragment key={item.name}>
              {idx > 0 ? <Separator /> : null}
              <div className="flex items-center justify-between gap-3 py-1">
                <span className="text-xs text-foreground">{t(item.labelKey)}</span>
                {shortcut ? (
                  <KbdChordGroup chord={shortcut} size="sm" />
                ) : (
                  <Badge size="sm" variant="outline">
                    {t("clipper.shortcutUnassigned")}
                  </Badge>
                )}
              </div>
            </React.Fragment>
          );
        })}
      </div>

      {hint ? <span className="text-[11px] leading-relaxed text-muted-foreground">{hint}</span> : null}
    </Card>
  );
}

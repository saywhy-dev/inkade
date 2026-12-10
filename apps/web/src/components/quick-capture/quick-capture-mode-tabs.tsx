import { useInkadeTranslation } from "@inkade/i18n";
import { Switch } from "@inkade/ui";
import type React from "react";
import {
  QUICK_CAPTURE_MODES,
  type QuickCaptureMode,
} from "./quick-capture-types.ts";

const MODE_LABEL_KEYS = {
  note: "composer.tabNote",
  task: "composer.tabTask",
  daily: "composer.tabDaily",
  /** E2E contract (`inbox-clipper-scope.spec.ts`) looks up a tab literally named "保存到 Inbox". */
  inbox: "dialogs.saveToInbox",
} as const;

export function QuickCaptureModeTabs({
  activeMode,
  onSelectMode,
}: {
  readonly activeMode: QuickCaptureMode;
  readonly onSelectMode: (mode: QuickCaptureMode) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className="flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-full border border-border/60 bg-muted/40 p-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      data-testid="quick-capture-mode-tabs"
      role="tablist"
    >
      {QUICK_CAPTURE_MODES.map((mode) => {
        const active = activeMode === mode;
        return (
          <button
            aria-selected={active}
            className={
              active
                ? "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full bg-background px-2.5 py-1 text-xs font-semibold text-foreground shadow-[var(--shadow-hairline)] transition-colors"
                : "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
            }
            data-mode={mode}
            key={mode}
            onClick={() => onSelectMode(mode)}
            role="tab"
            type="button"
          >
            {t(MODE_LABEL_KEYS[mode])}
          </button>
        );
      })}
    </div>
  );
}

export function ComposerCreateMoreToggle({
  enabled,
  onToggle,
}: {
  readonly enabled: boolean;
  readonly onToggle: (next: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <label className="flex min-w-0 cursor-pointer items-center gap-2" htmlFor="quick-capture-create-more">
      <Switch
        aria-label={t("composer.createMore")}
        checked={enabled}
        id="quick-capture-create-more"
        onCheckedChange={onToggle}
      />
      <span className="min-w-0 leading-tight">
        <span className="block truncate text-xs font-medium text-foreground">{t("composer.createMore")}</span>
        <span className="hidden truncate text-[11px] text-muted-foreground sm:block">{t("composer.createMoreHint")}</span>
      </span>
    </label>
  );
}

import type { AdeThreadBinding, AdeThreadStatus } from "@inkade/core";
import type { InkadeTranslate } from "./editor-formatters.ts";

export interface AdeStatusMeta {
  readonly priority: number;
  readonly isActive: boolean;
  readonly labelKey:
    | "common.statusQueued"
    | "common.statusRunning"
    | "common.statusWaitingInput"
    | "common.statusCompleted"
    | "common.statusFailed"
    | "common.statusArchived"
    | "editor.adeStatusCanceled"
    | "editor.adeStatusExpired";
  readonly chipClassName: string;
  readonly dotClassName: string;
  readonly badgeVariant:
    | "default"
    | "secondary"
    | "info"
    | "warning"
    | "success"
    | "error"
    | "outline";
}

/**
 * Single source of truth for ADE thread binding status presentation and priority ordering.
 */
export const ADE_STATUS_META: Readonly<Record<AdeThreadStatus, AdeStatusMeta>> = {
  waiting_input: {
    priority: 1,
    isActive: true,
    labelKey: "common.statusWaitingInput",
    chipClassName: "border-warning-border bg-warning/12 text-warning-text hover:bg-warning/18",
    dotClassName: "bg-ade-waiting",
    badgeVariant: "warning",
  },
  running: {
    priority: 2,
    isActive: true,
    labelKey: "common.statusRunning",
    chipClassName: "border-info-border bg-info/10 text-info-text hover:bg-info/15",
    dotClassName: "bg-ade-running inkade-ade-pulse",
    badgeVariant: "info",
  },
  queued: {
    priority: 3,
    isActive: true,
    labelKey: "common.statusQueued",
    chipClassName: "border-border bg-muted/70 text-muted-foreground hover:bg-muted",
    dotClassName: "bg-ade-queued",
    badgeVariant: "secondary",
  },
  failed: {
    priority: 4,
    isActive: false,
    labelKey: "common.statusFailed",
    chipClassName:
      "border-destructive-border bg-destructive/10 text-destructive-text hover:bg-destructive/15",
    dotClassName: "bg-ade-failed",
    badgeVariant: "error",
  },
  completed: {
    priority: 5,
    isActive: false,
    labelKey: "common.statusCompleted",
    chipClassName: "border-success-border bg-success/10 text-success-text hover:bg-success/15",
    dotClassName: "bg-ade-completed",
    badgeVariant: "success",
  },
  archived: {
    priority: 6,
    isActive: false,
    labelKey: "common.statusArchived",
    chipClassName: "border-border/60 bg-muted/40 text-muted-foreground/80 hover:bg-muted/60",
    dotClassName: "bg-ade-archived",
    badgeVariant: "outline",
  },
  canceled: {
    priority: 7,
    isActive: false,
    labelKey: "editor.adeStatusCanceled",
    chipClassName: "border-border/60 bg-muted/40 text-muted-foreground hover:bg-muted/60",
    dotClassName: "bg-muted-foreground/60",
    badgeVariant: "outline",
  },
  expired: {
    priority: 8,
    isActive: false,
    labelKey: "editor.adeStatusExpired",
    chipClassName: "border-warning-border bg-warning/10 text-warning-text hover:bg-warning/15",
    dotClassName: "bg-warning",
    badgeVariant: "warning",
  },
};

export function getAdeStatusLabel(status: AdeThreadStatus, t: InkadeTranslate): string {
  return t(ADE_STATUS_META[status].labelKey);
}

export function readBindingAnchorString(
  binding: Pick<AdeThreadBinding, "anchor">,
  key: "quote" | "headingSlug",
): string | null {
  const anchor = binding.anchor;
  if (!anchor || typeof anchor !== "object") return null;
  const direct = anchor[key];
  if (typeof direct === "string" && direct.trim().length > 0) {
    return direct.trim();
  }
  const nested = anchor.selectionAnchor;
  if (nested && typeof nested === "object" && !Array.isArray(nested)) {
    const val = (nested as Record<string, unknown>)[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

export function readBindingQuote(binding: Pick<AdeThreadBinding, "anchor">): string | null {
  return readBindingAnchorString(binding, "quote");
}

export function readBindingHeadingSlug(binding: Pick<AdeThreadBinding, "anchor">): string | null {
  return readBindingAnchorString(binding, "headingSlug");
}

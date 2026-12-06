import { useInkadeTranslation } from "@inkade/i18n";
import type { ActiveAgentToolCall } from "@inkade/sdk/react";
import type React from "react";

export interface ActiveAgentActivityBadgeProps {
  readonly activeAgentTools: readonly ActiveAgentToolCall[];
  readonly activeRunCount: number;
}

/**
 * Renders the pulsing active agent/tool run status badge in the top bar without duplicating JSX
 * across settings vs workspace route branches.
 */
export function ActiveAgentActivityBadge({
  activeAgentTools,
  activeRunCount,
}: ActiveAgentActivityBadgeProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();

  if (activeRunCount <= 0) {
    return null;
  }

  const firstTool = activeAgentTools[0];
  let title: string;
  if (firstTool) {
    title = firstTool.tokenName
      ? t("nav.agentToolActiveWithToken", {
          token: firstTool.tokenName,
          tool: firstTool.toolName,
        })
      : t("nav.agentToolActive", { tool: firstTool.toolName });
  } else {
    title = t("nav.activeAgentRunning", { count: activeRunCount });
  }

  const ariaLabel =
    activeAgentTools.length > 0
      ? t("nav.agentToolAria", { count: activeAgentTools.length })
      : t("nav.activeAgentRunning", { count: activeRunCount });

  return (
    <span
      aria-label={ariaLabel}
      className="hidden items-center gap-1.5 px-1.5 text-[11px] font-medium text-muted-foreground sm:inline-flex"
      data-slot="topbar-agent-activity"
      role="status"
      title={title}
    >
      <span
        aria-hidden="true"
        className="size-1.5 rounded-full bg-success animate-pulse"
        data-motion-essential="pulse"
      />
      <span className="tabular-nums">{activeRunCount}</span>
    </span>
  );
}

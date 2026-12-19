import { useInkadeTranslation } from "@inkade/i18n";
import type { ActiveAgentToolCall } from "@inkade/sdk/react";
import { StatusDot } from "@inkade/ui";
import { useRouter } from "@tanstack/react-router";
import type React from "react";
import { navigateRouterDynamic } from "../../features/shell/navigation.ts";

export interface ActiveAgentActivityBadgeProps {
  readonly activeAgentTools: readonly ActiveAgentToolCall[];
  readonly activeRunCount: number;
  readonly onClick?: (() => void) | undefined;
}

/**
 * Renders the pulsing active agent/tool run status trigger in the top bar without duplicating JSX
 * across settings vs workspace route branches, jumping to Inbox approvals/active sessions on click.
 */
export function ActiveAgentActivityBadge({
  activeAgentTools,
  activeRunCount,
  onClick,
}: ActiveAgentActivityBadgeProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const router = useRouter({ warn: false });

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

  const handleClick = (): void => {
    if (onClick) {
      onClick();
      return;
    }
    if (!router) return;
    void navigateRouterDynamic(router, {
      to: "/inbox",
      search: { tab: "exceptions" },
    });
  };

  return (
    <button
      aria-label={ariaLabel}
      className="hidden h-7 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground sm:inline-flex"
      data-slot="topbar-agent-activity"
      onClick={handleClick}
      title={title}
      type="button"
    >
      <StatusDot pulse size="xs" tone="success" />
      <span className="tabular-nums">{activeRunCount}</span>
    </button>
  );
}

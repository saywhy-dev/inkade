import { useInkadeTranslation } from "@inkade/i18n";
import type { ActiveAgentToolCall, RecentAgentToolFailure } from "@inkade/client-runtime";
import { Button, StatusDot } from "@inkade/ui";
import { CloseIcon } from "@inkade/ui/icons";
import { useRouter } from "@tanstack/react-router";
import type React from "react";
import { navigateRouterDynamic } from "../../features/shell/navigation.ts";

export interface ActiveAgentActivityBadgeProps {
  readonly activeAgentTools: readonly ActiveAgentToolCall[];
  readonly recentToolFailures?: readonly RecentAgentToolFailure[] | undefined;
  readonly activeRunCount: number;
  readonly onClick?: (() => void) | undefined;
  readonly onDismissFailures?: (() => void) | undefined;
}

function resolveFailureTitle(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  failure: RecentAgentToolFailure,
): string {
  if (failure.status === "denied") {
    return failure.tokenName
      ? t("nav.agentToolDeniedWithToken", {
          token: failure.tokenName,
          tool: failure.toolName,
        })
      : t("nav.agentToolDenied", { tool: failure.toolName });
  }
  return failure.tokenName
    ? t("nav.agentToolFailedWithToken", {
        token: failure.tokenName,
        tool: failure.toolName,
      })
    : t("nav.agentToolFailed", { tool: failure.toolName });
}

/**
 * Renders the top-bar agent/tool status micro-pill (active runs and recent MCP tool failures)
 * across desktop and mobile without duplicating JSX across settings vs workspace routes.
 */
export function ActiveAgentActivityBadge({
  activeAgentTools,
  recentToolFailures = [],
  activeRunCount,
  onClick,
  onDismissFailures,
}: ActiveAgentActivityBadgeProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const router = useRouter({ warn: false });

  const handleOpenExceptions = (): void => {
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

  if (recentToolFailures.length > 0) {
    const latestFailure = recentToolFailures[0]!;
    const failureTitle = resolveFailureTitle(t, latestFailure);
    const failureAria = t("nav.agentToolFailureAria", {
      count: recentToolFailures.length,
    });
    return (
      <div
        className="inline-flex h-7 shrink-0 items-center overflow-hidden rounded-[var(--radius-control)] border border-destructive/30 bg-destructive/10 text-xs font-medium text-destructive-text"
        data-slot="topbar-agent-activity"
        data-state="error"
      >
        <button
          aria-label={failureAria}
          className="inline-flex h-full cursor-pointer items-center gap-1.5 pl-2 pr-1 transition-colors hover:bg-destructive/15"
          onClick={handleOpenExceptions}
          title={failureTitle}
          type="button"
        >
          <StatusDot size="xs" tone="danger" />
          <span className="tabular-nums">{recentToolFailures.length}</span>
        </button>
        <Button
          aria-label={t("nav.agentToolFailureDismissAria")}
          className="h-full w-6 rounded-none text-destructive-text/80 hover:bg-destructive/15 hover:text-destructive-text"
          data-slot="topbar-agent-failure-dismiss"
          onClick={() => onDismissFailures?.()}
          size="icon-xs"
          variant="ghost"
        >
          <CloseIcon className="size-3" />
        </Button>
      </div>
    );
  }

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
    <button
      aria-label={ariaLabel}
      className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      data-slot="topbar-agent-activity"
      onClick={handleOpenExceptions}
      title={title}
      type="button"
    >
      <StatusDot pulse size="xs" tone="success" />
      <span className="tabular-nums">{activeRunCount}</span>
    </button>
  );
}

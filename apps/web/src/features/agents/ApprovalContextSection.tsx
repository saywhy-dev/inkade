import { AGENT_APPROVAL_RISKS, isSafeExternalDeepLink, type AgentPendingApproval } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn, InlineCallout } from "@inkade/ui";
import { ExternalLinkIcon, ShieldWarningIcon } from "@inkade/ui/icons";
import type React from "react";

export interface ApprovalContextSectionProps {
  readonly approval: AgentPendingApproval;
  readonly deepLink?: string | null | undefined;
}

export function ApprovalContextSection({
  approval,
  deepLink,
}: ApprovalContextSectionProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const context = approval.context?.trim();
  const highRisk = approval.risk === AGENT_APPROVAL_RISKS.byKey.High;
  const safeDeepLink = deepLink && isSafeExternalDeepLink(deepLink) ? deepLink : null;

  if (!context && !highRisk && !safeDeepLink) return null;

  return (
    <div className="flex flex-col gap-1.5" data-slot="approval-context-section">
      {highRisk ? (
        <InlineCallout
          className="px-2 py-1.5 font-medium"
          icon={<ShieldWarningIcon />}
          role="alert"
          tone="danger"
        >
          {t("agentControl.highRiskIrreversibleWarning")}
        </InlineCallout>
      ) : null}

      {context ? (
        <details className="group rounded-md border border-border/70 bg-muted/25 px-2.5 py-1.5">
          <summary className="cursor-pointer text-[11px] font-medium text-muted-foreground">
            {t("agentControl.approvalContextToggle")}
          </summary>
          <p className="mt-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-[11px] leading-relaxed text-foreground/85">
            {context}
          </p>
        </details>
      ) : null}

      {safeDeepLink ? (
        <a
          className={cn(
            "inline-flex w-fit items-center gap-1 text-[11px] font-medium text-primary hover:underline",
          )}
          href={safeDeepLink}
          rel="noreferrer noopener"
          target="_blank"
        >
          <ExternalLinkIcon className="size-3" />
          <span>{t("agentControl.openHostSession")}</span>
        </a>
      ) : null}
    </div>
  );
}

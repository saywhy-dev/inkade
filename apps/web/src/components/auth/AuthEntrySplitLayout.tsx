import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";

export interface AuthEntrySplitLayoutProps {
  readonly statusLabel: string;
  readonly card: React.ReactElement;
  readonly compact?: boolean | undefined;
}

export function AuthEntrySplitLayout({
  statusLabel,
  card,
  compact = false,
}: AuthEntrySplitLayoutProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  if (compact) {
    return (
      <div
        className="flex min-h-svh items-center justify-center bg-background p-4"
        data-testid="embed-compact-auth"
      >
        {card}
      </div>
    );
  }

  return (
    <div className="flex min-h-svh items-center justify-center bg-background px-4 py-8 sm:px-6 lg:px-10">
      <div className="mx-auto grid w-full max-w-5xl grid-cols-1 items-center gap-8 lg:grid-cols-12 lg:gap-12">
        <section
          aria-label={t("auth.bentoEyebrow")}
          className="order-2 flex flex-col gap-5 lg:order-1 lg:col-span-6"
          data-slot="auth-bento-overview"
        >
          <div className="inline-flex w-fit items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-muted-foreground">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
            <span>{t("auth.bentoEyebrow")}</span>
          </div>

          <div className="space-y-2.5">
            <h1 className="font-heading text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
              {t("auth.bentoHeadline")}
            </h1>
            <p className="max-w-xl text-sm leading-relaxed text-muted-foreground">
              {t("auth.bentoLead")}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-card p-3.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
                <span>{t("auth.bentoCardLocalTitle")}</span>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t("auth.bentoCardLocalDesc")}
              </p>
            </div>

            <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-card p-3.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warning" />
                <span>{t("auth.bentoCardScopeTitle")}</span>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t("auth.bentoCardScopeDesc")}
              </p>
            </div>

            <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-card p-3.5 sm:col-span-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                  <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />
                  <span>{t("auth.bentoCardDualTitle")}</span>
                </div>
                <span className="font-mono text-[11px] text-muted-foreground">{statusLabel}</span>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t("auth.bentoCardDualDesc")}
              </p>
            </div>
          </div>
        </section>

        <div className="order-1 flex w-full justify-center lg:order-2 lg:col-span-6 lg:justify-end">
          {card}
        </div>
      </div>
    </div>
  );
}

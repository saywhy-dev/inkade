import { useInkadeTranslation } from "@inkade/i18n";
import { Button } from "@inkade/ui";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import { RotateAnticlockwiseIcon } from "@solar-icons/react/linear/rotate-anticlockwise";
import { type ErrorComponentProps, useNavigate, useRouter } from "@tanstack/react-router";
import type React from "react";

export function InkadeRouteErrorFallback({
  error,
  reset,
}: ErrorComponentProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const router = useRouter();
  const navigate = useNavigate();
  const detail = error instanceof Error ? error.message : String(error);

  return (
    <div className="flex h-full min-h-[24rem] w-full flex-1 items-center justify-center bg-background p-6 text-foreground">
      <div className="flex w-full max-w-md flex-col gap-4 rounded-xl border border-border bg-card p-6 shadow-sm">
        <div className="flex items-start gap-3">
          <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-destructive/25 bg-destructive/10 text-destructive">
            <DangerTriangleIcon className="size-4" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h1 className="text-base font-semibold text-foreground">{t("common.errorTitle")}</h1>
            <p className="text-xs leading-relaxed text-muted-foreground">{t("common.errorDesc")}</p>
          </div>
        </div>
        {detail && (
          <pre className="max-h-32 overflow-auto rounded-md border border-border/70 bg-muted/40 px-3 py-2 font-mono text-[11px] whitespace-pre-wrap break-words text-muted-foreground">
            {detail}
          </pre>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            onClick={() => {
              void navigate({ to: "/daily" });
            }}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("common.errorBackToday")}
          </Button>
          <Button
            onClick={() => {
              reset();
              void router.invalidate();
            }}
            size="sm"
            type="button"
            variant="default"
          >
            <RotateAnticlockwiseIcon className="size-3.5" />
            {t("common.retry")}
          </Button>
        </div>
      </div>
    </div>
  );
}

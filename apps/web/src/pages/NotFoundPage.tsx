import { useInkadeTranslation } from "@inkade/i18n";
import { Button } from "@inkade/ui";
import { AlertCircleIcon, CalendarIcon, LibraryIcon } from "@inkade/ui/icons";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";

export interface NotFoundPageProps {
  readonly onGoToday?: (() => void) | undefined;
  readonly onGoLibrary?: (() => void) | undefined;
}

export function NotFoundPage({
  onGoToday,
  onGoLibrary,
}: NotFoundPageProps = {}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();

  const handleGoToday = (): void => {
    if (onGoToday) {
      onGoToday();
      return;
    }
    void navigate({ to: "/daily" });
  };

  const handleGoLibrary = (): void => {
    if (onGoLibrary) {
      onGoLibrary();
      return;
    }
    void navigate({ to: "/library" });
  };

  return (
    <div
      className="flex min-h-[24rem] flex-1 items-center justify-center bg-background p-6 text-foreground"
      data-testid="not-found-page"
    >
      <div className="flex w-full max-w-md flex-col items-center gap-4 rounded-xl border border-border bg-card p-8 text-center shadow-sm">
        <span className="inline-flex size-12 items-center justify-center rounded-xl border border-border bg-muted/50 text-muted-foreground">
          <AlertCircleIcon className="size-6" />
        </span>
        <div className="flex flex-col gap-1.5">
          <span className="font-mono text-xs font-medium tracking-wider text-muted-foreground">
            404
          </span>
          <h1 className="text-lg font-semibold tracking-tight text-foreground">
            {t("common.notFoundTitle")}
          </h1>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("common.notFoundDesc")}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          <Button onClick={handleGoToday} size="sm" type="button" variant="default">
            <CalendarIcon className="size-3.5" />
            <span>{t("common.errorBackToday")}</span>
          </Button>
          <Button onClick={handleGoLibrary} size="sm" type="button" variant="outline">
            <LibraryIcon className="size-3.5" />
            <span>{t("common.notFoundBackLibrary")}</span>
          </Button>
        </div>
      </div>
    </div>
  );
}

import { LoaderIcon } from "@solar-icons/react/linear/loader";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { cn } from "../lib/utils.ts";

export function Spinner({
  className,
  ...props
}: React.ComponentProps<typeof LoaderIcon>): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <LoaderIcon
      aria-label={t("common.loading")}
      className={cn("animate-spin", className)}
      data-motion-essential="pulse"
      data-slot="spinner"
      role="status"
      {...props}
    />
  );
}

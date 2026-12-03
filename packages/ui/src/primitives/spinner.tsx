import { LoaderIcon } from "@solar-icons/react/linear/loader";
import type React from "react";
import { cn } from "../lib/utils.ts";

export function Spinner({
  className,
  ...props
}: React.ComponentProps<typeof LoaderIcon>): React.ReactElement {
  return (
    <LoaderIcon
      aria-label="Loading"
      className={cn("animate-spin", className)}
      data-motion-essential="pulse"
      data-slot="spinner"
      role="status"
      {...props}
    />
  );
}

import type React from "react";
import { cn } from "@inkade/ui";

/** Crisp 2px insertion line with end caps, shared by Tasks and Library board cards. */
export function BoardDropIndicatorLine({
  className,
}: {
  readonly className?: string | undefined;
}): React.ReactElement {
  return (
    <div
      aria-hidden="true"
      className={cn("relative h-0.5 w-full shrink-0", className)}
      data-slot="board-drop-indicator"
    >
      <span className="absolute inset-0 rounded-full bg-primary" />
      <span className="absolute top-1/2 left-0 size-1.5 -translate-y-1/2 rounded-full bg-primary" />
      <span className="absolute top-1/2 right-0 size-1.5 -translate-y-1/2 rounded-full bg-primary" />
    </div>
  );
}

"use client";

import type { AdeThreadBinding } from "@inkade/core";
import { cn } from "@inkade/ui";
import type React from "react";
import { readBindingQuote } from "./ade-status.ts";
import { AdeThreadChip } from "./AdeThreadChip.tsx";

export interface MarginaliaBindingCardProps {
  readonly binding: AdeThreadBinding;
  readonly mode: "rail" | "inline";
  readonly top?: number | undefined;
  readonly cardRef?: ((node: HTMLDivElement | null) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
}

export function MarginaliaBindingCard({
  binding,
  mode,
  top,
  cardRef,
  onOpenBinding,
}: MarginaliaBindingCardProps): React.ReactElement {
  const isRail = mode === "rail";
  const bindingCardKey = `binding:${binding.id}`;
  const quote = readBindingQuote(binding);

  return (
    <div
      className={cn(
        "min-w-0 max-w-full border bg-card p-2.5 text-xs [overflow-wrap:anywhere]",
        isRail
          ? "absolute right-0 left-0 rounded-lg border-border"
          : "rounded-xl",
      )}
      data-marginalia-card-key={isRail ? bindingCardKey : undefined}
      ref={isRail ? cardRef : undefined}
      style={isRail && top !== undefined ? { top: `${top}px` } : undefined}
    >
      <AdeThreadChip binding={binding} compact onOpenInAde={onOpenBinding} />
      {quote && (
        <p
          className={cn(
            "mt-1.5 line-clamp-2 min-w-0 border-l-2 border-border pl-2 text-muted-foreground [overflow-wrap:anywhere]",
            isRail && "text-[11px]",
          )}
        >
          {quote}
        </p>
      )}
    </div>
  );
}

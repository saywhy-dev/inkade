import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";
import { cn } from "../lib/utils.ts";

export type EmptyDensity = "default" | "compact";

const EmptyDensityContext = React.createContext<EmptyDensity>("default");

const emptyMediaVariants = cva(
  "flex shrink-0 items-center justify-center [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    defaultVariants: {
      variant: "default",
    },
    variants: {
      variant: {
        default: "bg-transparent",
        icon: "relative flex size-9 shrink-0 items-center justify-center rounded-md border bg-card text-foreground shadow-[var(--shadow-control)] [&_svg:not([class*='size-'])]:size-4.5",
      },
    },
  },
);

export function Empty({
  className,
  density = "default",
  children,
  ...props
}: React.ComponentProps<"div"> & {
  readonly density?: EmptyDensity | undefined;
}): React.ReactElement {
  return (
    <EmptyDensityContext.Provider value={density}>
      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col items-center justify-center text-balance text-center",
          density === "compact"
            ? "gap-2 px-4 py-6"
            : "gap-6 px-6 py-12 md:py-20",
          className,
        )}
        data-density={density}
        data-slot="empty"
        {...props}
      >
        {children}
      </div>
    </EmptyDensityContext.Provider>
  );
}

export function EmptyHeader({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <div
      className={cn(
        "flex max-w-sm flex-col items-center text-center",
        className,
      )}
      data-slot="empty-header"
      {...props}
    />
  );
}

export function EmptyMedia({
  className,
  density,
  variant = "default",
  ...props
}: React.ComponentProps<"div"> &
  VariantProps<typeof emptyMediaVariants> & {
    readonly density?: EmptyDensity | undefined;
  }): React.ReactElement {
  const ctxDensity = React.useContext(EmptyDensityContext);
  const resolvedDensity = density ?? ctxDensity;
  if (resolvedDensity === "compact") {
    return (
      <div
        className={cn(
          "mb-2 flex size-7 shrink-0 items-center justify-center text-muted-foreground/75 [&_svg]:pointer-events-none [&_svg]:size-5 [&_svg]:shrink-0",
          className,
        )}
        data-density="compact"
        data-slot="empty-media"
        data-variant={variant}
        {...props}
      />
    );
  }
  return (
    <div
      className={cn("relative mb-6", className)}
      data-density="default"
      data-slot="empty-media"
      data-variant={variant}
      {...props}
    >
      {variant === "icon" && (
        <>
          <div
            aria-hidden="true"
            className={cn(
              emptyMediaVariants({ className, variant }),
              "pointer-events-none absolute bottom-px origin-bottom-left -translate-x-0.5 -rotate-10 scale-84 shadow-none",
            )}
          />
          <div
            aria-hidden="true"
            className={cn(
              emptyMediaVariants({ className, variant }),
              "pointer-events-none absolute bottom-px origin-bottom-right translate-x-0.5 rotate-10 scale-84 shadow-none",
            )}
          />
        </>
      )}
      <div
        className={cn(emptyMediaVariants({ className, variant }))}
        {...props}
      />
    </div>
  );
}

export function EmptyTitle({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  const density = React.useContext(EmptyDensityContext);
  return (
    <div
      className={cn(
        density === "compact"
          ? "text-[13px] font-medium text-foreground"
          : "font-semibold font-heading text-lg",
        className,
      )}
      data-slot="empty-title"
      {...props}
    />
  );
}

export function EmptyDescription({
  className,
  ...props
}: React.ComponentProps<"p">): React.ReactElement {
  const density = React.useContext(EmptyDensityContext);
  return (
    <div
      className={cn(
        "text-muted-foreground [&>a:hover]:text-primary [&>a]:underline [&>a]:underline-offset-4",
        density === "compact"
          ? "text-xs text-muted-foreground/85 [[data-slot=empty-title]+&]:mt-0.5"
          : "text-sm [[data-slot=empty-title]+&]:mt-1",
        className,
      )}
      data-slot="empty-description"
      {...props}
    />
  );
}

export function EmptyContent({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <div
      className={cn(
        "flex w-full min-w-0 max-w-sm flex-col items-center gap-4 text-balance text-sm",
        className,
      )}
      data-slot="empty-content"
      {...props}
    />
  );
}

"use client";

import type React from "react";
import { cn } from "../lib/utils.ts";

export type EditorPopoverDensity = "toolbar" | "menu" | "panel" | "flush";

const DENSITY_CLASS: Readonly<Record<EditorPopoverDensity, string>> = {
  toolbar: "flex flex-wrap items-center gap-0.5 p-1",
  menu: "flex flex-col p-1",
  panel: "flex flex-col gap-2 p-2.5",
  flush: "flex flex-col overflow-hidden",
};

type EditorPopoverBaseProps = {
  readonly density?: EditorPopoverDensity | undefined;
  readonly className?: string | undefined;
  readonly children: React.ReactNode;
};

export type EditorPopoverSurfaceProps =
  | (EditorPopoverBaseProps & {
      readonly as?: "div" | undefined;
      readonly surfaceRef?: React.Ref<HTMLDivElement> | undefined;
    } & React.HTMLAttributes<HTMLDivElement>)
  | (EditorPopoverBaseProps & {
      readonly as: "form";
      readonly surfaceRef?: React.Ref<HTMLFormElement> | undefined;
    } & React.FormHTMLAttributes<HTMLFormElement>);

/**
 * Shared floating surface contract for editor and reader menus, popovers, and inline panels.
 * Unifies radius (`--radius-menu`), border (`--border-overlay`), elevation (`--inkade-shadow-overlay`),
 * z-index (`--z-popup`), and density tiers across all floating tools.
 */
export function EditorPopoverSurface(props: EditorPopoverSurfaceProps): React.ReactElement {
  const { density = "panel", className, children } = props;
  const baseClassName = cn(
    "not-typeset z-[var(--z-popup)] max-w-[calc(100vw-24px)] rounded-[var(--radius-menu)] border border-[var(--border-overlay)] bg-popover text-popover-foreground shadow-[var(--inkade-shadow-overlay)]",
    DENSITY_CLASS[density],
    className,
  );

  if (props.as === "form") {
    const {
      as: _as,
      density: _density,
      className: _className,
      surfaceRef,
      children: _children,
      ...formProps
    } = props;
    return (
      <form
        {...formProps}
        className={baseClassName}
        data-inkade-ui-overlay="true"
        data-popover-density={density}
        ref={surfaceRef}
      >
        {children}
      </form>
    );
  }

  const {
    as: _as,
    density: _density,
    className: _className,
    surfaceRef,
    children: _children,
    ...divProps
  } = props;
  return (
    <div
      {...divProps}
      className={baseClassName}
      data-inkade-ui-overlay="true"
      data-popover-density={density}
      ref={surfaceRef}
    >
      {children}
    </div>
  );
}

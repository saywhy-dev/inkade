import type React from "react";
import { forwardRef } from "react";

export interface SolarCustomIconProps
  extends Omit<React.SVGProps<SVGSVGElement>, "color" | "title"> {
  readonly size?: string | number | undefined;
  readonly color?: string | undefined;
  readonly strokeWidth?: string | number | undefined;
  readonly alt?: string | undefined;
  readonly title?: string | undefined;
}

function buildSvgBaseProps(
  {
    alt,
    color,
    size,
    strokeWidth,
    className,
    style,
    ...rest
  }: SolarCustomIconProps,
  iconClassName: string,
) {
  const hasAccessibleName =
    alt !== undefined ||
    rest["aria-label"] !== undefined ||
    rest.title !== undefined;

  const mergedStyle: React.CSSProperties = { ...style };
  if (color !== undefined) {
    mergedStyle.color = color;
  }
  if (size !== undefined) {
    const dim = typeof size === "number" ? `${size}px` : size;
    mergedStyle.width = dim;
    mergedStyle.height = dim;
  } else if (!("fontSize" in mergedStyle)) {
    mergedStyle.fontSize = "var(--solar-size, 24px)";
  }
  if (strokeWidth !== undefined) {
    mergedStyle.strokeWidth = String(strokeWidth);
  }

  return {
    alt,
    props: {
      xmlns: "http://www.w3.org/2000/svg",
      fill: "none",
      viewBox: "0 0 24 24",
      strokeLinecap: "round" as const,
      strokeLinejoin: "round" as const,
      ...rest,
      ...(size === undefined ? { width: "1em", height: "1em" } : {}),
      ...(color === undefined ? { color: "var(--solar-color, currentColor)" } : {}),
      ...(strokeWidth === undefined
        ? { strokeWidth: "var(--solar-stroke-width, 1.5)" }
        : {}),
      className: className ? `solar ${iconClassName} ${className}` : `solar ${iconClassName}`,
      ...(Object.keys(mergedStyle).length > 0 ? { style: mergedStyle } : {}),
      ...(hasAccessibleName ? {} : { "aria-hidden": "true" as const }),
    },
  };
}

function createSolarCustomIcon(
  displayName: string,
  iconSlug: string,
  renderPaths: () => React.ReactNode,
) {
  const Component = forwardRef<SVGSVGElement, SolarCustomIconProps>(
    function CustomSolarSvg(rawProps, ref) {
      const { alt, props } = buildSvgBaseProps(rawProps, `solar-${iconSlug}`);
      return (
        <svg ref={ref} {...props}>
          {alt ? <title>{alt}</title> : null}
          {renderPaths()}
        </svg>
      );
    },
  );
  Component.displayName = displayName;
  return Component;
}

/** Typographic Heading 1 glyph proportioned to Solar 1.5px stroke metrics. */
export const Heading1Icon = createSolarCustomIcon(
  "Heading1Icon",
  "custom-heading-1",
  () => (
    <>
      <path d="M4 6.5V17.5" stroke="currentColor" />
      <path d="M12 6.5V17.5" stroke="currentColor" />
      <path d="M4 12H12" stroke="currentColor" />
      <path d="M16.5 9.2L19 7V17.5" stroke="currentColor" />
    </>
  ),
);

/** Typographic Heading 2 glyph proportioned to Solar 1.5px stroke metrics. */
export const Heading2Icon = createSolarCustomIcon(
  "Heading2Icon",
  "custom-heading-2",
  () => (
    <>
      <path d="M3.5 6.5V17.5" stroke="currentColor" />
      <path d="M11.5 6.5V17.5" stroke="currentColor" />
      <path d="M3.5 12H11.5" stroke="currentColor" />
      <path
        d="M15.2 9.4C15.4 7.8 16.6 6.8 18.1 6.8C19.6 6.8 20.6 7.8 20.6 9.1C20.6 10.6 19.3 11.7 17.5 13.4L15 15.8V17.2H20.8"
        stroke="currentColor"
      />
    </>
  ),
);

/** Typographic Heading 3 glyph proportioned to Solar 1.5px stroke metrics. */
export const Heading3Icon = createSolarCustomIcon(
  "Heading3Icon",
  "custom-heading-3",
  () => (
    <>
      <path d="M3.5 6.5V17.5" stroke="currentColor" />
      <path d="M11.5 6.5V17.5" stroke="currentColor" />
      <path d="M3.5 12H11.5" stroke="currentColor" />
      <path
        d="M15.3 8.1C15.9 7.2 16.9 6.8 18 6.8C19.6 6.8 20.6 7.8 20.6 9.1C20.6 10.5 19.5 11.5 18 11.8C19.7 12.1 20.8 13.2 20.8 14.8C20.8 16.4 19.5 17.5 17.8 17.5C16.6 17.5 15.6 17 15 16.2"
        stroke="currentColor"
      />
    </>
  ),
);

/** Editorial Sigma (Σ) math glyph in Solar 1.5px geometry. */
export const SigmaIcon = createSolarCustomIcon(
  "SigmaIcon",
  "custom-sigma",
  () => (
    <path
      d="M18 7.5V5.5H6L13.2 12L6 18.5H18V16.5"
      stroke="currentColor"
    />
  ),
);

/** Geometric "Aa" case-sensitive toggle glyph in Solar 1.5px geometry. */
export const CaseSensitiveIcon = createSolarCustomIcon(
  "CaseSensitiveIcon",
  "custom-case-sensitive",
  () => (
    <>
      <path d="M3.2 17.5L7.4 6.5L11.6 17.5" stroke="currentColor" />
      <path d="M4.6 14.2H10.2" stroke="currentColor" />
      <circle cx="17" cy="14.2" r="3.2" stroke="currentColor" />
      <path d="M20.2 11V17.5" stroke="currentColor" />
    </>
  ),
);

/** Tri-node Webhook circuit glyph aligned to Solar's 1.5px circular geometry. */
export const WebhookIcon = createSolarCustomIcon(
  "WebhookIcon",
  "custom-webhook",
  () => (
    <>
      <circle cx="12" cy="5.5" r="2.2" stroke="currentColor" />
      <circle cx="6" cy="17.2" r="2.2" stroke="currentColor" />
      <circle cx="18" cy="17.2" r="2.2" stroke="currentColor" />
      <path d="M10.4 7.3L7.2 15.2" stroke="currentColor" />
      <path d="M13.6 7.3L16.8 15.2" stroke="currentColor" />
      <path d="M8.2 17.2H15.8" stroke="currentColor" />
    </>
  ),
);

/** Inkade outline document hierarchical tree emblem in Solar 1.5px stroke style. */
export const ListTreeIcon = createSolarCustomIcon(
  "ListTreeIcon",
  "custom-list-tree",
  () => (
    <>
      <circle cx="5.2" cy="6.5" r="1.4" stroke="currentColor" />
      <path d="M9.5 6.5H20.5" stroke="currentColor" />
      <path d="M5.2 9.2V14.5C5.2 16.2 5.2 17.2 6.8 17.2H10.5" stroke="currentColor" />
      <path d="M5.2 12H10.5" stroke="currentColor" />
      <path d="M13.5 12H20.5" stroke="currentColor" />
      <path d="M13.5 17.2H20.5" stroke="currentColor" />
    </>
  ),
);

/** Squircle gallery frame with diagonal slash for failed/missing image fallback. */
export const ImageOffIcon = createSolarCustomIcon(
  "ImageOffIcon",
  "custom-image-off",
  () => (
    <>
      <path d="M3 3L21 21" stroke="currentColor" />
      <path
        d="M9.2 2.2C10.05 2 11 2 12 2C16.714 2 19.0711 2 20.5355 3.46447C22 4.92893 22 7.28595 22 12C22 13.02 22 13.94 21.84 14.78"
        stroke="currentColor"
      />
      <path
        d="M17.2 21.84C15.95 22 14.2 22 12 22C7.28595 22 4.92893 22 3.46447 20.5355C2 19.0711 2 16.714 2 12C2 9.75 2 8.02 2.16 6.75"
        stroke="currentColor"
      />
      <path d="M4.2 16.8L8.4 13.2L11.2 15.8" stroke="currentColor" />
    </>
  ),
);

/** Bare CLI prompt ">_" glyph matching Solar's stroke weight and round caps. */
export const TerminalPromptIcon = createSolarCustomIcon(
  "TerminalPromptIcon",
  "custom-terminal-prompt",
  () => (
    <>
      <path d="M5 8L10.2 12L5 16" stroke="currentColor" />
      <path d="M12.2 16H19" stroke="currentColor" />
    </>
  ),
);

/** Clean "@" mention glyph without outer circle. */
export const AtSignIcon = createSolarCustomIcon(
  "AtSignIcon",
  "custom-at-sign",
  () => (
    <>
      <circle cx="12" cy="12" r="3.6" stroke="currentColor" />
      <path
        d="M15.6 12V13.4C15.6 14.8 16.6 15.8 17.9 15.8C19.5 15.8 20.5 14.4 20.5 12C20.5 7.30558 16.6944 3.5 12 3.5C7.30558 3.5 3.5 7.30558 3.5 12C3.5 16.6944 7.30558 20.5 12 20.5C13.85 20.5 15.56 19.91 16.95 18.9"
        stroke="currentColor"
      />
    </>
  ),
);

/** Clean diagonal "/" slash command glyph. */
export const SlashIcon = createSolarCustomIcon(
  "SlashIcon",
  "custom-slash",
  () => <path d="M15.5 4.5L8.5 19.5" stroke="currentColor" />,
);

/** Clean return-key "↵" glyph aligned to Solar 1.5px stroke curves. */
export const CornerDownLeftIcon = createSolarCustomIcon(
  "CornerDownLeftIcon",
  "custom-corner-down-left",
  () => (
    <>
      <path
        d="M18.5 5.5V12C18.5 14.357 18.5 15.5355 17.7678 16.2678C17.0355 17 15.857 17 13.5 17H6"
        stroke="currentColor"
      />
      <path d="M9.5 13.5L6 17L9.5 20.5" stroke="currentColor" />
    </>
  ),
);

/**
 * Curated Solar Linear glyph subset for the injected page UI (reader, selection toolbar, region
 * picker, highlight overlay, toasts).
 *
 * Why this file exists: `@inkade/ui/icons` resolves semantic names through `IconPackContext`, so
 * the *default* pack (`solar-linear`, 242 glyphs) can never be tree-shaken away — importing a
 * single semantic icon from the barrel drags the whole pack plus `@solar-icons/react` (≈210 KB)
 * into every third-party page the extension touches.
 *
 * The injected overlay has no icon-pack switching today (it always renders the Solar Linear pack
 * through `DEFAULT_ICON_CONTEXT_VALUE`), so this module keeps the exact same geometry, class hooks
 * (`solar`, `solar-<name>`, `inkade-icon`, `inkade-icon--solar-linear`), size/stroke defaults, and
 * accessibility behaviour, for only the 24 glyphs that are actually rendered.
 *
 * Geometry provenance: `@solar-icons/react` v2.8.0 (MIT) `linear/*` — regenerate with
 * `bun run apps/clipper/scripts/gen-page-ui-icons.ts`. Names are validated against
 * `INKADE_ICON_NAMES` (`@inkade/ui/icons`) by `page-ui-icons.test.tsx`.
 */
import type { InkadeIconName } from "@inkade/ui/icons";
import type React from "react";

export interface PageUiIconProps extends Omit<React.SVGProps<SVGSVGElement>, "color" | "title"> {
  readonly size?: string | number | undefined;
  readonly color?: string | undefined;
  readonly strokeWidth?: string | number | undefined;
  /** Accepted for API parity with `@inkade/ui` semantic icons; the Solar Linear pack has no duotone glyphs. */
  readonly duotone?: boolean | undefined;
  readonly alt?: string | undefined;
  readonly title?: string | undefined;
}

export type PageUiIconComponent = React.FunctionComponent<PageUiIconProps>;

function toSizeDimension(size: string | number): string {
  return typeof size === "number" ? `${size}px` : size;
}

function createPageUiIcon(
  solarSlug: string,
  displayName: string,
  catalogName: string,
  children: React.ReactNode,
): PageUiIconComponent {
  function PageUiIcon({
    size,
    color,
    strokeWidth,
    duotone: _duotone,
    alt,
    title,
    className,
    style,
    ...rest
  }: PageUiIconProps): React.ReactElement {
    const accessible =
      alt !== undefined ||
      title !== undefined ||
      rest["aria-label"] !== undefined ||
      rest["aria-labelledby"] !== undefined;
    const mergedStyle: React.CSSProperties = { ...style };
    if (color !== undefined) mergedStyle.color = color;
    if (size !== undefined) {
      const dimension = toSizeDimension(size);
      mergedStyle.width = dimension;
      mergedStyle.height = dimension;
    }
    if (strokeWidth !== undefined) mergedStyle.strokeWidth = String(strokeWidth);
    if (size === undefined && !("fontSize" in mergedStyle)) {
      mergedStyle.fontSize = "var(--solar-size, 24px)";
    }
    const classes = ["solar", `solar-${solarSlug}-linear`, "inkade-icon", "inkade-icon--solar-linear"];
    if (className) classes.push(className);
    return (
      <svg
        {...rest}
        aria-hidden={accessible ? undefined : true}
        className={classes.join(" ")}
        color={color === undefined ? "var(--solar-color, currentColor)" : undefined}
        data-inkade-icon={catalogName}
        fill="none"
        height={size === undefined ? "1em" : undefined}
        strokeWidth={strokeWidth === undefined ? "var(--solar-stroke-width, 1.5)" : undefined}
        style={mergedStyle}
        viewBox="0 0 24 24"
        width={size === undefined ? "1em" : undefined}
        xmlns="http://www.w3.org/2000/svg"
      >
        {alt !== undefined ? <title>{alt}</title> : null}
        {children}
      </svg>
    );
  }
  PageUiIcon.displayName = displayName;
  return PageUiIcon;
}

/**
 * Semantic name of every vendored glyph, checked against the `@inkade/ui/icons` catalog at
 * compile time (`InkadeIconName`) and at test time (`INKADE_ICON_NAMES`).
 */
export const PAGE_UI_ICON_NAMES = {
  AlertTriangleIcon: "alert-triangle",
  ArrowLeftDownIcon: "arrow-left-down",
  ArrowUpRightIcon: "arrow-up-right",
  BookmarkCheckIcon: "bookmark-check",
  ChatIcon: "chat",
  ChatPlusIcon: "chat-plus",
  CheckCircleIcon: "check-circle",
  CheckIcon: "check",
  ChevronLeftIcon: "chevron-left",
  ChevronRightIcon: "chevron-right",
  CloseIcon: "close",
  CopyIcon: "copy",
  ExternalLinkIcon: "external-link",
  EyeOffIcon: "eye-off",
  InfoCircleIcon: "info-circle",
  MinusIcon: "minus",
  PanelLeftIcon: "panel-left",
  PlusIcon: "plus",
  PrinterIcon: "printer",
  RotateCcwIcon: "rotate-ccw",
  ScissorsIcon: "scissors",
  SendIcon: "send",
  SparklesIcon: "sparkles",
  TrashIcon: "trash",
} as const satisfies Record<string, InkadeIconName>;

export const AlertTriangleIcon: PageUiIconComponent = createPageUiIcon(
  "danger-triangle",
  "AlertTriangleIcon",
  "alert-triangle",
  (
    <>
      <path d="M11.6363 21H12.3637C17.7864 21 20.4978 21 21.5937 19.428C22.6897 17.856 21.4771 15.7061 19.0519 11.4063L18.6883 10.7615C15.7699 5.58716 14.3107 3 12 3C9.68925 3 8.23007 5.58716 5.31171 10.7615L4.94805 11.4063C2.52291 15.7061 1.31034 17.856 2.40626 19.428C3.50217 21 6.21356 21 11.6363 21Z" strokeLinecap="round" stroke="currentColor" />
      <path d="M12 8V13" strokeLinecap="round" stroke="currentColor" />
      <path d="M12 16H12.0001" strokeLinecap="round" strokeLinejoin="round" stroke="currentColor" />
    </>
  ),
);

export const ArrowLeftDownIcon: PageUiIconComponent = createPageUiIcon(
  "arrow-left-down",
  "ArrowLeftDownIcon",
  "arrow-left-down",
  (
    <>
      <path d="M18 6L6 18M15 18L6 18V9" strokeLinecap="round" strokeLinejoin="round" stroke="currentColor" />
    </>
  ),
);

export const ArrowUpRightIcon: PageUiIconComponent = createPageUiIcon(
  "arrow-right-up",
  "ArrowUpRightIcon",
  "arrow-up-right",
  (
    <>
      <path d="M6 18L18 6M18 15V6H9" strokeLinecap="round" strokeLinejoin="round" stroke="currentColor" />
    </>
  ),
);

export const BookmarkCheckIcon: PageUiIconComponent = createPageUiIcon(
  "bookmark-check",
  "BookmarkCheckIcon",
  "bookmark-check",
  (
    <>
      <path d="M21 11.0975V16.0909C21 19.1875 21 20.7358 20.2659 21.4123C19.9158 21.735 19.4739 21.9377 19.0031 21.9915C18.016 22.1045 16.8633 21.0849 14.5578 19.0458C13.5388 18.1445 13.0292 17.6938 12.4397 17.5751C12.1494 17.5166 11.8506 17.5166 11.5603 17.5751C10.9708 17.6938 10.4612 18.1445 9.44216 19.0458C7.13673 21.0849 5.98402 22.1045 4.99692 21.9915C4.52615 21.9377 4.08421 21.735 3.73411 21.4123C3 20.7358 3 19.1875 3 16.0909V11.0975C3 6.80891 3 4.6646 4.31802 3.3323C5.63604 2 7.75736 2 12 2C16.2426 2 18.364 2 19.682 3.3323C21 4.6646 21 6.80891 21 11.0975Z" strokeLinecap="round" stroke="currentColor" />
      <path d="M8.75 10.2512L10.6071 12.2012L15.25 7.32617" strokeLinecap="round" strokeLinejoin="round" stroke="currentColor" />
    </>
  ),
);

export const ChatIcon: PageUiIconComponent = createPageUiIcon(
  "chat-square",
  "ChatIcon",
  "chat",
  (
    <>
      <path d="M13.6288 20.4718C14.0492 19.7614 14.2595 19.4062 14.5972 19.2098C14.9349 19.0134 15.36 19.0061 16.2104 18.9915C17.4658 18.9698 18.2531 18.8929 18.9134 18.6194C20.1386 18.1119 21.1119 17.1386 21.6194 15.9134C22 14.9946 22 13.8297 22 11.5V10.5C22 7.22657 22 5.58985 21.2632 4.38751C20.8509 3.71473 20.2853 3.14908 19.6125 2.7368C18.4101 2 16.7734 2 13.5 2H10.5C7.22657 2 5.58985 2 4.38751 2.7368C3.71473 3.14908 3.14908 3.71473 2.7368 4.38751C2 5.58985 2 7.22657 2 10.5V11.5C2 13.8297 2 14.9946 2.3806 15.9134C2.88807 17.1386 3.86144 18.1119 5.08658 18.6194C5.74689 18.8929 6.53422 18.9698 7.78958 18.9915C8.63992 19.0061 9.06509 19.0134 9.40279 19.2098C9.74049 19.4063 9.95073 19.7614 10.3712 20.4718L10.9133 21.3877C11.3965 22.204 12.6035 22.204 13.0867 21.3877L13.6288 20.4718Z" strokeLinecap="round" stroke="currentColor" />
    </>
  ),
);

export const ChatPlusIcon: PageUiIconComponent = createPageUiIcon(
  "chat-square-plus",
  "ChatPlusIcon",
  "chat-plus",
  (
    <>
      <path d="M13.6288 20.4718C14.0492 19.7615 14.2595 19.4062 14.5972 19.2098C14.9349 19.0134 15.36 19.0061 16.2104 18.9915C17.4658 18.9698 18.2531 18.8929 18.9134 18.6194C20.1386 18.1119 21.1119 17.1386 21.6194 15.9134C22 14.9946 22 13.8297 22 11.5V10.5C22 7.22657 22 5.58985 21.2632 4.38751C20.8509 3.71473 20.2853 3.14908 19.6125 2.7368C18.4101 2 16.7734 2 13.5 2H10.5C7.22657 2 5.58985 2 4.38751 2.7368C3.71473 3.14908 3.14908 3.71473 2.7368 4.38751C2 5.58985 2 7.22657 2 10.5V11.5C2 13.8297 2 14.9946 2.3806 15.9134C2.88807 17.1386 3.86144 18.1119 5.08658 18.6194C5.74689 18.8929 6.53422 18.9698 7.78958 18.9915C8.63992 19.0061 9.06509 19.0134 9.40279 19.2098C9.74049 19.4063 9.95073 19.7614 10.3712 20.4718L10.9133 21.3877C11.3965 22.204 12.6035 22.204 13.0867 21.3877L13.6288 20.4718Z" strokeLinecap="round" stroke="currentColor" />
      <path d="M15 10.4824L12 10.4824M12 10.4824L9 10.4824M12 10.4824L12 7.48242M12 10.4824L12 13.4824" strokeLinecap="round" stroke="currentColor" />
    </>
  ),
);

export const CheckCircleIcon: PageUiIconComponent = createPageUiIcon(
  "check-circle",
  "CheckCircleIcon",
  "check-circle",
  (
    <>
      <circle cx="12" cy="12" r="10" strokeLinecap="round" stroke="currentColor" />
      <path d="M8.5 12.5L10.5 14.5L15.5 9.5" strokeLinecap="round" strokeLinejoin="round" stroke="currentColor" />
    </>
  ),
);

export const CheckIcon: PageUiIconComponent = createPageUiIcon(
  "check",
  "CheckIcon",
  "check",
  (
    <>
      <path d="M5 13L9 17L19 7" strokeLinecap="round" strokeLinejoin="round" stroke="currentColor" />
    </>
  ),
);

export const ChevronLeftIcon: PageUiIconComponent = createPageUiIcon(
  "alt-arrow-left",
  "ChevronLeftIcon",
  "chevron-left",
  (
    <>
      <path d="M15 5L9 12L15 19" strokeLinecap="round" strokeLinejoin="round" stroke="currentColor" />
    </>
  ),
);

export const ChevronRightIcon: PageUiIconComponent = createPageUiIcon(
  "alt-arrow-right",
  "ChevronRightIcon",
  "chevron-right",
  (
    <>
      <path d="M9 5L15 12L9 19" strokeLinecap="round" strokeLinejoin="round" stroke="currentColor" />
    </>
  ),
);

export const CloseIcon: PageUiIconComponent = createPageUiIcon(
  "close",
  "CloseIcon",
  "close",
  (
    <>
      <path d="M19.0068 5L5.00684 19" strokeLinecap="round" stroke="currentColor" />
      <path d="M19 19L5 5" strokeLinecap="round" stroke="currentColor" />
    </>
  ),
);

export const CopyIcon: PageUiIconComponent = createPageUiIcon(
  "copy",
  "CopyIcon",
  "copy",
  (
    <>
      <path d="M12 22H15C17.8284 22 19.2426 22 20.1213 21.1213C21 20.2426 21 18.8284 21 16V11C21 8.17157 21 6.75736 20.1213 5.87868C19.2426 5 17.8284 5 15 5H12C9.17157 5 7.75736 5 6.87868 5.87868C6 6.75736 6 8.17157 6 11V16C6 18.8284 6 20.2426 6.87868 21.1213C7.75736 22 9.17157 22 12 22Z" strokeLinecap="round" stroke="currentColor" />
      <path d="M6 19C4.34315 19 3 17.6569 3 16V10C3 6.22876 3 4.34315 4.17157 3.17157C5.34315 2 7.22876 2 11 2H15C16.6569 2 18 3.34315 18 5" strokeLinecap="round" stroke="currentColor" />
    </>
  ),
);

export const ExternalLinkIcon: PageUiIconComponent = createPageUiIcon(
  "square-top-down",
  "ExternalLinkIcon",
  "external-link",
  (
    <>
      <path d="M13 11L22 2M22 7.34375V2H16.6562" strokeLinecap="round" strokeLinejoin="round" stroke="currentColor" />
      <path d="M22 12C22 16.714 22 19.0711 20.5355 20.5355C19.0711 22 16.714 22 12 22C7.28595 22 4.92893 22 3.46447 20.5355C2 19.0711 2 16.714 2 12C2 7.28595 2 4.92893 3.46447 3.46447C4.92893 2 7.28595 2 12 2" strokeLinecap="round" stroke="currentColor" />
    </>
  ),
);

export const EyeOffIcon: PageUiIconComponent = createPageUiIcon(
  "eye-off",
  "EyeOffIcon",
  "eye-off",
  (
    <>
      <path d="M19.8211 16.3655C20.1524 16.009 20.4535 15.6486 20.7251 15.2957C21.575 14.1915 22 13.6394 22 12C22 10.3606 21.575 9.8085 20.7251 8.7043C19.028 6.4996 16.1819 4 12 4C10.5848 4 9.32255 4.2863 8.20605 4.7505" strokeLinecap="round" strokeLinejoin="round" stroke="currentColor" />
      <path d="M6.0017 6.00171C4.8851 6.81961 3.9806 7.78751 3.2749 8.70431C2.425 9.80851 2 10.3606 2 12C2 13.6394 2.425 14.1915 3.2749 15.2957C4.972 17.5004 7.8181 20 12 20C14.4428 20 16.4298 19.1471 17.9983 17.9983" strokeLinecap="round" strokeLinejoin="round" stroke="currentColor" />
      <path d="M14.1213 14.1213C13.5785 14.6642 12.8285 15 12 15C10.3431 15 9 13.6569 9 12C9 11.1715 9.3358 10.4215 9.8787 9.87869" strokeLinecap="round" strokeLinejoin="round" stroke="currentColor" />
      <path d="M12.4961 9.04089C13.7552 9.25059 14.749 10.2444 14.9587 11.5035" strokeLinecap="round" strokeLinejoin="round" stroke="currentColor" />
      <path d="M2 2L22 22" strokeLinecap="round" strokeLinejoin="round" stroke="currentColor" />
    </>
  ),
);

export const InfoCircleIcon: PageUiIconComponent = createPageUiIcon(
  "info-circle",
  "InfoCircleIcon",
  "info-circle",
  (
    <>
      <circle cx="12" cy="12" r="10" strokeLinecap="round" stroke="currentColor" />
      <path d="M12 17V11" strokeLinecap="round" stroke="currentColor" />
      <path d="M12 8H12.0001" strokeLinecap="round" strokeLinejoin="round" stroke="currentColor" />
    </>
  ),
);

export const MinusIcon: PageUiIconComponent = createPageUiIcon(
  "minus",
  "MinusIcon",
  "minus",
  (
    <>
      <path d="M20 12L4 12" strokeLinecap="round" stroke="currentColor" />
    </>
  ),
);

export const PanelLeftIcon: PageUiIconComponent = createPageUiIcon(
  "sidebar-minimalistic",
  "PanelLeftIcon",
  "panel-left",
  (
    <>
      <path d="M10 21H14C17.7712 21 19.6569 21 20.8284 19.8284C22 18.6569 22 16.7712 22 13V11C22 7.22876 22 5.34315 20.8284 4.17157C19.6569 3 17.7712 3 14 3H10C6.22876 3 4.34315 3 3.17157 4.17157C2 5.34315 2 7.22876 2 11V13C2 16.7712 2 18.6569 3.17157 19.8284C4.34315 21 6.22876 21 10 21Z" strokeLinecap="round" stroke="currentColor" />
      <path d="M15 21L15 3" strokeLinecap="round" stroke="currentColor" />
    </>
  ),
);

export const PlusIcon: PageUiIconComponent = createPageUiIcon(
  "add",
  "PlusIcon",
  "plus",
  (
    <>
      <path d="M4 12L20 12" strokeLinecap="round" stroke="currentColor" />
      <path d="M12.0204 4L12.0205 20.0003" strokeLinecap="round" stroke="currentColor" />
    </>
  ),
);

export const PrinterIcon: PageUiIconComponent = createPageUiIcon(
  "printer",
  "PrinterIcon",
  "printer",
  (
    <>
      <path d="M9 10H6" strokeLinecap="round" stroke="currentColor" />
      <path d="M19 14L5 14" strokeLinecap="round" stroke="currentColor" />
      <path d="M17.9827 6C17.9359 4.44655 17.7626 3.51998 17.1213 2.87868C16.2426 2 14.8284 2 12 2C9.17157 2 7.75736 2 6.87868 2.87868C6.23738 3.51998 6.06413 4.44655 6.01732 6M18 14V16C18 18.8284 18 20.2426 17.1213 21.1213C16.2426 22 14.8284 22 12 22C9.17157 22 7.75736 22 6.87868 21.1213C6 20.2426 6 18.8284 6 16V14" strokeLinecap="round" stroke="currentColor" />
      <path d="M15 16.5H9" strokeLinecap="round" stroke="currentColor" />
      <path d="M13 19H9" strokeLinecap="round" stroke="currentColor" />
      <path d="M17 10H17.0001" strokeLinecap="round" strokeLinejoin="round" stroke="currentColor" />
      <path d="M17.9832 17.9827H18C19.5535 17.9359 20.48 17.7626 21.1213 17.1213C22 16.2426 22 14.8284 22 12C22 9.17157 22 7.75736 21.1213 6.87868C20.2426 6 18.8284 6 16 6H8C5.17157 6 3.75736 6 2.87868 6.87868C2 7.75736 2 9.17157 2 12C2 14.8284 2 16.2426 2.87868 17.1213C3.51998 17.7626 4.44655 17.9359 6 17.9827H6.01681" strokeLinecap="round" stroke="currentColor" />
    </>
  ),
);

export const RotateCcwIcon: PageUiIconComponent = createPageUiIcon(
  "rotate-anticlockwise",
  "RotateCcwIcon",
  "rotate-ccw",
  (
    <>
      <path d="M16 22H15C12.1716 22 10.7574 22 9.8787 21.121C9 20.243 9 18.829 9 16V8C9 5.172 9 3.757 9.8787 2.879C10.7574 2 12.1716 2 15 2H16C18.8284 2 20.2426 2 21.1213 2.879C22 3.757 22 5.172 22 8V16C22 18.829 22 20.243 21.1213 21.121C20.2426 22 18.8284 22 16 22Z" stroke="currentColor" />
      <path d="M6.5 10.0071C4.6403 10.0331 3.586 10.1711 2.8787 10.8791C2 11.7571 2 13.1721 2 16.0001C2 18.8281 2 20.2431 2.8787 21.1211C3.586 21.8291 4.6403 21.9671 6.5 21.9941" strokeLinecap="round" stroke="currentColor" />
      <path d="M3.5 6.986L2 8C2 4.985 4.1623 2.483 7 2" strokeLinecap="round" strokeLinejoin="round" stroke="currentColor" />
    </>
  ),
);

export const ScissorsIcon: PageUiIconComponent = createPageUiIcon(
  "scissors",
  "ScissorsIcon",
  "scissors",
  (
    <>
      <path d="M16.4013 20.5L6 2M22 19C22 20.6569 20.6569 22 19 22C17.3431 22 16 20.6569 16 19C16 17.3431 17.3431 16 19 16C20.6569 16 22 17.3431 22 19Z" strokeLinecap="round" stroke="currentColor" />
      <path d="M7.59865 20.5L18 2M2 19C2 20.6569 3.34315 22 5 22C6.65685 22 8 20.6569 8 19C8 17.3431 6.65685 16 5 16C3.34315 16 2 17.3431 2 19Z" strokeLinecap="round" stroke="currentColor" />
    </>
  ),
);

export const SendIcon: PageUiIconComponent = createPageUiIcon(
  "plane",
  "SendIcon",
  "send",
  (
    <>
      <path d="M18.6357 15.6701L20.3521 10.5208C21.8516 6.02242 22.6013 3.77322 21.414 2.58595C20.2268 1.39869 17.9776 2.14842 13.4792 3.64788L8.32987 5.36432C4.69923 6.57453 2.88392 7.17964 2.36806 8.06698C1.87731 8.91112 1.87731 9.95369 2.36806 10.7978C2.88392 11.6852 4.69923 12.2903 8.32986 13.5005C8.91282 13.6948 9.2043 13.792 9.44793 13.9551C9.68404 14.1131 9.88687 14.316 10.0449 14.5521C10.208 14.7957 10.3052 15.0872 10.4995 15.6701C11.7097 19.3008 12.3148 21.1161 13.2022 21.6319C14.0463 22.1227 15.0889 22.1227 15.933 21.6319C16.8204 21.1161 17.4255 19.3008 18.6357 15.6701Z" strokeLinecap="round" stroke="currentColor" />
      <path d="M10.1357 13.803L15.6847 8.31521" strokeLinecap="round" stroke="currentColor" />
    </>
  ),
);

export const SparklesIcon: PageUiIconComponent = createPageUiIcon(
  "sparkles",
  "SparklesIcon",
  "sparkles",
  (
    <>
      <path d="M11.597 10.9016C11.8669 11.386 12.0131 11.5933 12.2123 11.7881C12.4115 11.9829 12.6142 12.1336 13.0985 12.4037L13.5393 12.6495C15.2434 13.5998 16.4286 14.0405 16.4286 14.7853C16.4286 15.5301 15.2434 15.9708 13.5393 16.9211L13.0985 17.167C12.6142 17.437 12.3998 17.592 12.2123 17.7825C12.0248 17.9731 11.8669 18.1846 11.597 18.669L11.3512 19.11C10.4013 20.8147 9.96076 22.0003 9.21627 22.0003C8.47178 22.0003 8.0311 20.8148 7.08116 19.11L6.8354 18.669C6.56546 18.1846 6.37271 17.9453 6.21633 17.7825C6.03141 17.6002 5.81445 17.437 5.33019 17.1669L4.88932 16.9211C3.18522 15.9708 2 15.53 2 14.7853C2 14.0405 3.18522 13.5998 4.88932 12.6495L5.33019 12.4036C5.81444 12.1336 6.05392 11.9709 6.21633 11.788C6.41103 11.6099 6.56545 11.3861 6.8354 10.9016L7.08116 10.4606C8.0311 8.75587 8.47178 7.57031 9.21627 7.57031C9.96076 7.57031 10.4013 8.75587 11.3512 10.4606L11.597 10.9016Z" strokeLinecap="round" stroke="currentColor" />
      <path d="M15.9908 3.38516C16.103 3.58659 16.1638 3.67274 16.2467 3.75375C16.3295 3.83476 16.4138 3.89743 16.6152 4.00971L16.7985 4.11194C17.5071 4.50706 18 4.69033 18 5C18 5.30967 17.5071 5.49294 16.7985 5.88806L16.6152 5.99029C16.4138 6.10257 16.3247 6.16703 16.2467 6.24625C16.1687 6.32547 16.103 6.41341 15.9908 6.61484L15.8886 6.79822C15.4936 7.50704 15.3104 8 15.0008 8C14.6912 8 14.508 7.50704 14.1129 6.79822L14.0107 6.61484C13.8985 6.41341 13.8183 6.31391 13.7533 6.24623C13.6764 6.17041 13.5862 6.10256 13.3848 5.99027L13.2015 5.88805C12.4929 5.49292 12 5.30966 12 4.99998C12 4.69031 12.4929 4.50705 13.2015 4.11192L13.3848 4.0097C13.5862 3.89741 13.6858 3.82975 13.7533 3.75374C13.8343 3.67966 13.8985 3.58659 14.0107 3.38516L14.1129 3.20178C14.508 2.49296 14.6912 2 15.0008 2C15.3104 2 15.4936 2.49296 15.8886 3.20178L15.9908 3.38516Z" strokeLinecap="round" stroke="currentColor" />
      <path d="M20.6605 8.92344C20.7354 9.05772 20.7759 9.11516 20.8311 9.16917C20.8863 9.22317 20.9425 9.26495 21.0768 9.33981L21.199 9.40796C21.6714 9.67138 22 9.79355 22 10C22 10.2064 21.6714 10.3286 21.199 10.592L21.0768 10.6602C20.9425 10.735 20.8831 10.778 20.8311 10.8308C20.7791 10.8836 20.7354 10.9423 20.6605 11.0766L20.5924 11.1988C20.329 11.6714 20.2069 12 20.0005 12C19.7941 12 19.672 11.6714 19.4086 11.1988L19.3405 11.0766C19.2657 10.9423 19.2122 10.8759 19.1689 10.8308C19.1176 10.7803 19.0575 10.735 18.9232 10.6602L18.801 10.592C18.3286 10.3286 18 10.2064 18 9.99999C18 9.79354 18.3286 9.67137 18.801 9.40795L18.9232 9.3398C19.0575 9.26494 19.1239 9.21983 19.1689 9.16916C19.2229 9.11977 19.2657 9.05772 19.3405 8.92344L19.4086 8.80119C19.672 8.32864 19.7941 8 20.0005 8C20.2069 8 20.329 8.32864 20.5924 8.80119L20.6605 8.92344Z" strokeLinecap="round" stroke="currentColor" />
    </>
  ),
);

export const TrashIcon: PageUiIconComponent = createPageUiIcon(
  "trash-bin-minimalistic",
  "TrashIcon",
  "trash",
  (
    <>
      <path d="M9.1709 4C9.58273 2.83481 10.694 2 12.0002 2C13.3064 2 14.4177 2.83481 14.8295 4" strokeLinecap="round" stroke="currentColor" />
      <path d="M20.5001 6H3.5" strokeLinecap="round" stroke="currentColor" />
      <path d="M18.8332 8.5L18.3732 15.3991C18.1962 18.054 18.1077 19.3815 17.2427 20.1907C16.3777 21 15.0473 21 12.3865 21H11.6132C8.95235 21 7.62195 21 6.75694 20.1907C5.89194 19.3815 5.80344 18.054 5.62644 15.3991L5.1665 8.5" strokeLinecap="round" stroke="currentColor" />
      <path d="M9.5 11L10 16" strokeLinecap="round" stroke="currentColor" />
      <path d="M14.5 11L14 16" strokeLinecap="round" stroke="currentColor" />
    </>
  ),
);

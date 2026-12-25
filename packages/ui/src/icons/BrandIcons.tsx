import type React from "react";
import { forwardRef, useId } from "react";

export interface BrandIconProps
  extends Omit<React.SVGProps<SVGSVGElement>, "children" | "title"> {
  readonly variant?: "color" | "mono" | undefined;
  readonly alt?: string | undefined;
  readonly title?: string | undefined;
}

function getAccessibilityProps(
  alt: string | undefined,
  rest: { readonly "aria-label"?: string | undefined; readonly title?: string | undefined },
) {
  const named =
    alt !== undefined ||
    rest["aria-label"] !== undefined ||
    rest.title !== undefined;
  return named ? {} : { "aria-hidden": "true" as const };
}

/** Claude Code mascot logo (source: @lobehub/icons-static-svg, MIT). */
export const ClaudeCodeLogo = forwardRef<SVGSVGElement, BrandIconProps>(
  function ClaudeCodeLogo({ variant = "color", alt, className, ...rest }, ref) {
    return (
      <svg
        ref={ref}
        fill="none"
        viewBox="0 0 24 24"
        width="1em"
        height="1em"
        {...getAccessibilityProps(alt, rest)}
        className={className}
        {...rest}
      >
        {alt ? <title>{alt}</title> : null}
        <path
          clipRule="evenodd"
          d="M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z"
          fill={variant === "color" ? "#D97757" : "currentColor"}
          fillRule="evenodd"
        />
      </svg>
    );
  },
);

/** OpenAI Codex logo (source: @lobehub/icons-static-svg, MIT). */
export const CodexLogo = forwardRef<SVGSVGElement, BrandIconProps>(
  function CodexLogo({ variant = "mono", alt, className, ...rest }, ref) {
    const uid = useId();
    const gradId = `${uid}-codex-grad`;
    const isColor = variant === "color";
    return (
      <svg
        ref={ref}
        fill={isColor ? "none" : "currentColor"}
        fillRule="evenodd"
        viewBox="0 0 24 24"
        width="1em"
        height="1em"
        {...getAccessibilityProps(alt, rest)}
        className={className}
        {...rest}
      >
        {alt ? <title>{alt}</title> : null}
        {isColor ? (
          <>
            <path
              d="M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z"
              fill={`url(#${gradId})`}
            />
            <defs>
              <linearGradient
                gradientUnits="userSpaceOnUse"
                id={gradId}
                x1="12"
                x2="12"
                y1="3"
                y2="21"
              >
                <stop stopColor="#B1A7FF" />
                <stop offset="0.5" stopColor="#7A9DFF" />
                <stop offset="1" stopColor="#3941FF" />
              </linearGradient>
            </defs>
          </>
        ) : (
          <path
            clipRule="evenodd"
            d="M8.086.457a6.105 6.105 0 013.046-.415c1.333.153 2.521.72 3.564 1.7a.117.117 0 00.107.029c1.408-.346 2.762-.224 4.061.366l.063.03.154.076c1.357.703 2.33 1.77 2.918 3.198.278.679.418 1.388.421 2.126a5.655 5.655 0 01-.18 1.631.167.167 0 00.04.155 5.982 5.982 0 011.578 2.891c.385 1.901-.01 3.615-1.183 5.14l-.182.22a6.063 6.063 0 01-2.934 1.851.162.162 0 00-.108.102c-.255.736-.511 1.364-.987 1.992-1.199 1.582-2.962 2.462-4.948 2.451-1.583-.008-2.986-.587-4.21-1.736a.145.145 0 00-.14-.032c-.518.167-1.04.191-1.604.185a5.924 5.924 0 01-2.595-.622 6.058 6.058 0 01-2.146-1.781c-.203-.269-.404-.522-.551-.821a7.74 7.74 0 01-.495-1.283 6.11 6.11 0 01-.017-3.064.166.166 0 00.008-.074.115.115 0 00-.037-.064 5.958 5.958 0 01-1.38-2.202 5.196 5.196 0 01-.333-1.589 6.915 6.915 0 01.188-2.132c.45-1.484 1.309-2.648 2.577-3.493.282-.188.55-.334.802-.438.286-.12.573-.22.861-.304a.129.129 0 00.087-.087A6.016 6.016 0 015.635 2.31C6.315 1.464 7.132.846 8.086.457zm-.804 7.85a.848.848 0 00-1.473.842l1.694 2.965-1.688 2.848a.849.849 0 001.46.864l1.94-3.272a.849.849 0 00.007-.854l-1.94-3.393zm5.446 6.24a.849.849 0 000 1.695h4.848a.849.849 0 000-1.696h-4.848z"
          />
        )}
      </svg>
    );
  },
);

/** Cursor IDE logo (source: @lobehub/icons-static-svg, MIT). */
export const CursorLogo = forwardRef<SVGSVGElement, BrandIconProps>(
  function CursorLogo({ alt, className, ...rest }, ref) {
    return (
      <svg
        ref={ref}
        fill="currentColor"
        fillRule="evenodd"
        viewBox="0 0 24 24"
        width="1em"
        height="1em"
        {...getAccessibilityProps(alt, rest)}
        className={className}
        {...rest}
      >
        {alt ? <title>{alt}</title> : null}
        <path d="M22.106 5.68L12.5.135a.998.998 0 00-.998 0L1.893 5.68a.84.84 0 00-.419.726v11.186c0 .3.16.577.42.727l9.607 5.547a.999.999 0 00.998 0l9.608-5.547a.84.84 0 00.42-.727V6.407a.84.84 0 00-.42-.726zm-.603 1.176L12.228 22.92c-.063.108-.228.064-.228-.061V12.34a.59.59 0 00-.295-.51l-9.11-5.26c-.107-.062-.063-.228.062-.228h18.55c.264 0 .428.286.296.514z" />
      </svg>
    );
  },
);

/** Antigravity logo (source: @lobehub/icons-static-svg, MIT). */
export const AntigravityLogo = forwardRef<SVGSVGElement, BrandIconProps>(
  function AntigravityLogo({ variant = "color", alt, className, ...rest }, ref) {
    const uid = useId();
    const maskId = `${uid}-ag-m`;
    const f1 = `${uid}-ag-1`;
    const f2 = `${uid}-ag-2`;
    const f6 = `${uid}-ag-6`;
    const f7 = `${uid}-ag-7`;
    if (variant === "mono") {
      return (
        <svg
          ref={ref}
          fill="currentColor"
          fillRule="evenodd"
          viewBox="0 0 24 24"
          width="1em"
          height="1em"
          {...getAccessibilityProps(alt, rest)}
          className={className}
          {...rest}
        >
          {alt ? <title>{alt}</title> : null}
          <path d="M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z" />
        </svg>
      );
    }
    return (
      <svg
        ref={ref}
        fill="none"
        viewBox="0 0 24 24"
        width="1em"
        height="1em"
        {...getAccessibilityProps(alt, rest)}
        className={className}
        {...rest}
      >
        {alt ? <title>{alt}</title> : null}
        <mask
          height="23"
          id={maskId}
          maskUnits="userSpaceOnUse"
          width="24"
          x="0"
          y="1"
        >
          <path
            d="M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z"
            fill="#fff"
          />
        </mask>
        <g mask={`url(#${maskId})`}>
          <g filter={`url(#${f7})`}>
            <path
              d="M2.572-8.185C.392-3.329 2.778 2.472 7.9 4.771c5.122 2.3 11.042.227 13.222-4.63 2.18-4.855-.205-10.656-5.327-12.955-5.122-2.3-11.042-.227-13.222 4.63z"
              fill="#FBBC04"
            />
          </g>
          <g filter={`url(#${f2})`}>
            <path
              d="M15.269 7.747c1.058 4.557 5.691 7.374 10.348 6.293 4.657-1.082 7.575-5.653 6.516-10.21-1.058-4.556-5.691-7.374-10.348-6.292-4.657 1.082-7.575 5.653-6.516 10.21z"
              fill="#FC413D"
            />
          </g>
          <g filter={`url(#${f1})`}>
            <path
              d="M-7.608 14.703c3.352 3.424 9.126 3.208 12.896-.483 3.77-3.69 4.108-9.459.756-12.883C2.69-2.087-3.083-1.871-6.853 1.82c-3.77 3.69-4.108 9.458-.755 12.883z"
              fill="#00B95C"
            />
          </g>
          <g filter={`url(#${f6})`}>
            <path
              d="M-3.267 38.686c-5.277-2.072 3.742-19.117 5.984-24.83 2.243-5.712 8.34-8.664 13.616-6.592 5.278 2.071 11.533 13.482 9.29 19.195-2.242 5.713-23.613 14.298-28.89 12.227z"
              fill="#3186FF"
            />
          </g>
        </g>
        <defs>
          <filter
            colorInterpolationFilters="sRGB"
            filterUnits="userSpaceOnUse"
            height="36.595"
            id={f1}
            width="36.632"
            x="-19.099"
            y="-10.278"
          >
            <feFlood floodOpacity="0" result="BackgroundImageFix" />
            <feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
            <feGaussianBlur stdDeviation="4.591" />
          </filter>
          <filter
            colorInterpolationFilters="sRGB"
            filterUnits="userSpaceOnUse"
            height="38.565"
            id={f2}
            width="38.9"
            x="4.251"
            y="-13.493"
          >
            <feFlood floodOpacity="0" result="BackgroundImageFix" />
            <feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
            <feGaussianBlur stdDeviation="5.4" />
          </filter>
          <filter
            colorInterpolationFilters="sRGB"
            filterUnits="userSpaceOnUse"
            height="46.523"
            id={f6}
            width="45.114"
            x="-11.96"
            y="-0.46"
          >
            <feFlood floodOpacity="0" result="BackgroundImageFix" />
            <feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
            <feGaussianBlur stdDeviation="3.531" />
          </filter>
          <filter
            colorInterpolationFilters="sRGB"
            filterUnits="userSpaceOnUse"
            height="35.276"
            id={f7}
            width="35.978"
            x="-6.143"
            y="-21.659"
          >
            <feFlood floodOpacity="0" result="BackgroundImageFix" />
            <feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
            <feGaussianBlur stdDeviation="3.954" />
          </filter>
        </defs>
      </svg>
    );
  },
);

/** GitHub Copilot logo (source: @lobehub/icons-static-svg, MIT). */
export const CopilotLogo = forwardRef<SVGSVGElement, BrandIconProps>(
  function CopilotLogo({ alt, className, ...rest }, ref) {
    return (
      <svg
        ref={ref}
        fill="currentColor"
        fillRule="evenodd"
        viewBox="0 0 24 24"
        width="1em"
        height="1em"
        {...getAccessibilityProps(alt, rest)}
        className={className}
        {...rest}
      >
        {alt ? <title>{alt}</title> : null}
        <path d="M19.245 5.364c1.322 1.36 1.877 3.216 2.11 5.817.622 0 1.2.135 1.592.654l.73.964c.21.278.323.61.323.955v2.62c0 .339-.173.669-.453.868C20.239 19.602 16.157 21.5 12 21.5c-4.6 0-9.205-2.583-11.547-4.258-.28-.2-.452-.53-.453-.868v-2.62c0-.345.113-.679.321-.956l.73-.963c.392-.517.974-.654 1.593-.654l.029-.297c.25-2.446.81-4.213 2.082-5.52 2.461-2.54 5.71-2.851 7.146-2.864h.198c1.436.013 4.685.323 7.146 2.864zm-7.244 4.328c-.284 0-.613.016-.962.05-.123.447-.305.85-.57 1.108-1.05 1.023-2.316 1.18-2.994 1.18-.638 0-1.306-.13-1.851-.464-.516.165-1.012.403-1.044.996a65.882 65.882 0 00-.063 2.884l-.002.48c-.002.563-.005 1.126-.013 1.69.002.326.204.63.51.765 2.482 1.102 4.83 1.657 6.99 1.657 2.156 0 4.504-.555 6.985-1.657a.854.854 0 00.51-.766c.03-1.682.006-3.372-.076-5.053-.031-.596-.528-.83-1.046-.996-.546.333-1.212.464-1.85.464-.677 0-1.942-.157-2.993-1.18-.266-.258-.447-.661-.57-1.108-.32-.032-.64-.049-.96-.05zm-2.525 4.013c.539 0 .976.426.976.95v1.753c0 .525-.437.95-.976.95a.964.964 0 01-.976-.95v-1.752c0-.525.437-.951.976-.951zm5 0c.539 0 .976.426.976.95v1.753c0 .525-.437.95-.976.95a.964.964 0 01-.976-.95v-1.752c0-.525.437-.951.976-.951zM7.635 5.087c-1.05.102-1.935.438-2.385.906-.975 1.037-.765 3.668-.21 4.224.405.394 1.17.657 1.995.657h.09c.649-.013 1.785-.176 2.73-1.11.435-.41.705-1.433.675-2.47-.03-.834-.27-1.52-.63-1.813-.39-.336-1.275-.482-2.265-.394zm6.465.394c-.36.292-.6.98-.63 1.813-.03 1.037.24 2.06.675 2.47.968.957 2.136 1.104 2.776 1.11h.044c.825 0 1.59-.263 1.995-.657.555-.556.765-3.187-.21-4.224-.45-.468-1.335-.804-2.385-.906-.99-.088-1.875.058-2.265.394zM12 7.615c-.24 0-.525.015-.84.044.03.16.045.336.06.526l-.001.159a2.94 2.94 0 01-.014.25c.225-.022.425-.027.612-.028h.366c.187 0 .387.006.612.028-.015-.146-.015-.277-.015-.409.015-.19.03-.365.06-.526a9.29 9.29 0 00-.84-.044z" />
      </svg>
    );
  },
);

/** OpenCode logo (source: @lobehub/icons-static-svg, MIT). */
export const OpenCodeLogo = forwardRef<SVGSVGElement, BrandIconProps>(
  function OpenCodeLogo({ alt, className, ...rest }, ref) {
    return (
      <svg
        ref={ref}
        fill="currentColor"
        fillRule="evenodd"
        viewBox="0 0 24 24"
        width="1em"
        height="1em"
        {...getAccessibilityProps(alt, rest)}
        className={className}
        {...rest}
      >
        {alt ? <title>{alt}</title> : null}
        <path d="M16 6H8v12h8V6zm4 16H4V2h16v20z" />
      </svg>
    );
  },
);

/** Pi agent logo (source: @lobehub/icons-static-svg, MIT). */
export const PiLogo = forwardRef<SVGSVGElement, BrandIconProps>(
  function PiLogo({ alt, className, ...rest }, ref) {
    return (
      <svg
        ref={ref}
        fill="currentColor"
        fillRule="evenodd"
        viewBox="0 0 24 24"
        width="1em"
        height="1em"
        {...getAccessibilityProps(alt, rest)}
        className={className}
        {...rest}
      >
        {alt ? <title>{alt}</title> : null}
        <path
          clipRule="evenodd"
          d="M1 1h16.5v11H12v5.5H6.5V23H1V1zm5.5 5.5V12H12V6.5H6.5z"
        />
        <path d="M17.5 12H23v11h-5.5V12z" />
      </svg>
    );
  },
);

/** Google Gemini logo (source: @lobehub/icons-static-svg, MIT). */
export const GeminiLogo = forwardRef<SVGSVGElement, BrandIconProps>(
  function GeminiLogo({ variant = "color", alt, className, ...rest }, ref) {
    const uid = useId();
    const g0 = `${uid}-gm-0`;
    const g1 = `${uid}-gm-1`;
    const g2 = `${uid}-gm-2`;
    if (variant === "mono") {
      return (
        <svg
          ref={ref}
          fill="currentColor"
          fillRule="evenodd"
          viewBox="0 0 24 24"
          width="1em"
          height="1em"
          {...getAccessibilityProps(alt, rest)}
          className={className}
          {...rest}
        >
          {alt ? <title>{alt}</title> : null}
          <path d="M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z" />
        </svg>
      );
    }
    const starPath =
      "M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z";
    return (
      <svg
        ref={ref}
        fill="none"
        viewBox="0 0 24 24"
        width="1em"
        height="1em"
        {...getAccessibilityProps(alt, rest)}
        className={className}
        {...rest}
      >
        {alt ? <title>{alt}</title> : null}
        <path d={starPath} fill="#3186FF" />
        <path d={starPath} fill={`url(#${g0})`} />
        <path d={starPath} fill={`url(#${g1})`} />
        <path d={starPath} fill={`url(#${g2})`} />
        <defs>
          <linearGradient gradientUnits="userSpaceOnUse" id={g0} x1="7" x2="11" y1="15.5" y2="12">
            <stop stopColor="#08B962" />
            <stop offset="1" stopColor="#08B962" stopOpacity="0" />
          </linearGradient>
          <linearGradient gradientUnits="userSpaceOnUse" id={g1} x1="8" x2="11.5" y1="5.5" y2="11">
            <stop stopColor="#F94543" />
            <stop offset="1" stopColor="#F94543" stopOpacity="0" />
          </linearGradient>
          <linearGradient gradientUnits="userSpaceOnUse" id={g2} x1="3.5" x2="17.5" y1="13.5" y2="12">
            <stop stopColor="#FABC12" />
            <stop offset="0.46" stopColor="#FABC12" stopOpacity="0" />
          </linearGradient>
        </defs>
      </svg>
    );
  },
);

/** Model Context Protocol (MCP) logo (source: @lobehub/icons-static-svg, MIT). */
export const McpLogo = forwardRef<SVGSVGElement, BrandIconProps>(
  function McpLogo({ alt, className, ...rest }, ref) {
    return (
      <svg
        ref={ref}
        fill="currentColor"
        fillRule="evenodd"
        viewBox="0 0 24 24"
        width="1em"
        height="1em"
        {...getAccessibilityProps(alt, rest)}
        className={className}
        {...rest}
      >
        {alt ? <title>{alt}</title> : null}
        <path d="M15.688 2.343a2.588 2.588 0 00-3.61 0l-9.626 9.44a.863.863 0 01-1.203 0 .823.823 0 010-1.18l9.626-9.44a4.313 4.313 0 016.016 0 4.116 4.116 0 011.204 3.54 4.3 4.3 0 013.609 1.18l.05.05a4.115 4.115 0 010 5.9l-8.706 8.537a.274.274 0 000 .393l1.788 1.754a.823.823 0 010 1.18.863.863 0 01-1.203 0l-1.788-1.753a1.92 1.92 0 010-2.754l8.706-8.538a2.47 2.47 0 000-3.54l-.05-.049a2.588 2.588 0 00-3.607-.003l-7.172 7.034-.002.002-.098.097a.863.863 0 01-1.204 0 .823.823 0 010-1.18l7.273-7.133a2.47 2.47 0 00-.003-3.537z" />
        <path d="M14.485 4.703a.823.823 0 000-1.18.863.863 0 00-1.204 0l-7.119 6.982a4.115 4.115 0 000 5.9 4.314 4.314 0 006.016 0l7.12-6.982a.823.823 0 000-1.18.863.863 0 00-1.204 0l-7.119 6.982a2.588 2.588 0 01-3.61 0 2.47 2.47 0 010-3.54l7.12-6.982z" />
      </svg>
    );
  },
);

/** Official Inkade project brand mark (matches apps/web/public/icon.svg). */
export const InkadeLogo = forwardRef<SVGSVGElement, Omit<BrandIconProps, "variant">>(
  function InkadeLogo({ alt, className, ...rest }, ref) {
    const uid = useId();
    const squircleId = `${uid}-inkade-squircle`;
    return (
      <svg
        ref={ref}
        fill="none"
        shapeRendering="crispEdges"
        viewBox="0 0 64 64"
        width="1em"
        height="1em"
        {...getAccessibilityProps(alt, rest)}
        className={className}
        {...rest}
      >
        {alt ? <title>{alt}</title> : null}
        <defs>
          <clipPath id={squircleId}>
            <rect height="64" rx="14.4" width="64" />
          </clipPath>
        </defs>
        <g clipPath={`url(#${squircleId})`}>
          <rect fill="#7c30f4" height="64" width="64" />
          <path
            d="M53 7h1v1h-1zM52 8h1v1h-1zM54 8h3v1h-3zM51 9h1v1h-1zM56 9h1v1h-1zM50 10h2v1h-2zM57 10h1v1h-1zM49 11h1v1h-1zM52 11h1v1h-1zM56 11h1v1h-1zM49 12h1v1h-1zM53 12h1v1h-1zM56 12h1v1h-1zM48 13h3v1h-3zM54 13h2v1h-2zM47 14h1v1h-1zM51 14h1v1h-1zM45 15h1v1h-1zM52 15h2v1h-2zM43 16h1v1h-1zM43 17h1v1h-1zM52 17h1v1h-1zM43 18h1v1h-1zM47 18h2v1h-2zM52 18h1v1h-1zM43 19h1v1h-1zM47 19h2v1h-2zM52 19h1v1h-1zM43 20h1v1h-1zM52 20h1v1h-1zM43 21h1v1h-1zM51 21h1v1h-1zM43 22h1v1h-1zM45 22h1v1h-1zM49 22h2v1h-2zM43 23h2v1h-2zM46 23h2v1h-2zM43 24h1v1h-1zM45 24h1v1h-1zM14 25h2v1h-2zM43 25h2v1h-2zM14 26h1v1h-1zM16 26h2v1h-2zM13 27h1v1h-1zM17 27h1v1h-1zM13 28h1v1h-1zM19 28h1v1h-1zM28 28h2v1h-2zM12 29h1v1h-1zM20 29h1v1h-1zM28 29h1v1h-1zM30 29h1v1h-1zM33 29h3v1h-3zM12 30h1v1h-1zM21 30h1v1h-1zM26 30h1v1h-1zM29 30h1v1h-1zM31 30h2v1h-2zM34 30h1v1h-1zM12 31h1v1h-1zM21 31h1v1h-1zM26 31h2v1h-2zM29 31h1v1h-1zM31 31h1v1h-1zM33 31h1v1h-1zM37 31h1v1h-1zM45 31h2v1h-2zM12 32h1v1h-1zM22 32h1v1h-1zM26 32h1v1h-1zM28 32h2v1h-2zM33 32h1v1h-1zM35 32h1v1h-1zM37 32h1v1h-1zM43 32h2v1h-2zM47 32h2v1h-2zM11 33h1v1h-1zM23 33h4v1h-4zM28 33h1v1h-1zM32 33h2v1h-2zM36 33h1v1h-1zM40 33h3v1h-3zM49 33h2v1h-2zM11 34h1v1h-1zM25 34h2v1h-2zM35 34h1v1h-1zM38 34h2v1h-2zM51 34h3v1h-3zM11 35h1v1h-1zM35 35h5v1h-5zM45 35h2v1h-2zM53 35h1v1h-1zM11 36h1v1h-1zM15 36h1v1h-1zM38 36h2v1h-2zM44 36h1v1h-1zM47 36h1v1h-1zM53 36h1v1h-1zM11 37h1v1h-1zM43 37h1v1h-1zM48 37h1v1h-1zM54 37h1v1h-1zM10 38h1v1h-1zM19 38h4v1h-4zM43 38h1v1h-1zM49 38h1v1h-1zM54 38h1v1h-1zM10 39h1v1h-1zM17 39h2v1h-2zM23 39h1v1h-1zM49 39h1v1h-1zM54 39h1v1h-1zM10 40h1v1h-1zM16 40h1v1h-1zM24 40h1v1h-1zM44 40h2v1h-2zM49 40h2v1h-2zM55 40h1v1h-1zM7 41h4v1h-4zM15 41h1v1h-1zM25 41h1v1h-1zM45 41h1v1h-1zM49 41h3v1h-3zM55 41h1v1h-1zM8 42h1v1h-1zM15 42h1v1h-1zM46 42h1v1h-1zM52 42h4v1h-4zM9 43h1v1h-1zM14 43h1v1h-1zM22 43h2v1h-2zM26 43h1v1h-1zM49 43h1v1h-1zM7 44h4v1h-4zM14 44h1v1h-1zM22 44h2v1h-2zM26 44h1v1h-1zM34 44h12v1h-12zM49 44h1v1h-1zM6 45h2v1h-2zM14 45h1v1h-1zM26 45h1v1h-1zM34 45h1v1h-1zM39 45h4v1h-4zM45 45h1v1h-1zM49 45h1v1h-1zM6 46h2v1h-2zM14 46h1v1h-1zM25 46h1v1h-1zM29 46h2v1h-2zM34 46h1v1h-1zM45 46h1v1h-1zM48 46h4v1h-4zM5 47h1v1h-1zM14 47h1v1h-1zM24 47h2v1h-2zM29 47h3v1h-3zM35 47h1v1h-1zM45 47h1v1h-1zM50 47h2v1h-2zM4 48h4v1h-4zM15 48h1v1h-1zM23 48h2v1h-2zM30 48h1v1h-1zM36 48h1v1h-1zM44 48h1v1h-1zM49 48h1v1h-1zM4 49h1v1h-1zM8 49h2v1h-2zM17 49h5v1h-5zM35 49h1v1h-1zM39 49h4v1h-4zM50 49h2v1h-2zM7 50h1v1h-1zM30 50h3v1h-3zM34 50h1v1h-1zM6 51h1v1h-1zM10 51h1v1h-1zM28 51h3v1h-3zM32 51h1v1h-1zM34 51h1v1h-1zM53 51h1v1h-1zM6 52h1v1h-1zM9 52h1v1h-1zM23 52h1v1h-1zM25 52h3v1h-3zM29 52h1v1h-1zM33 52h2v1h-2zM50 52h4v1h-4zM8 53h1v1h-1zM24 53h1v1h-1zM29 53h1v1h-1zM51 53h1v1h-1zM8 54h4v1h-4zM24 54h1v1h-1zM28 54h1v1h-1zM48 54h5v1h-5zM10 55h1v1h-1zM25 55h1v1h-1zM28 55h1v1h-1zM49 55h1v1h-1zM51 55h2v1h-2zM7 56h3v1h-3zM26 56h2v1h-2zM49 56h1v1h-1zM9 57h1v1h-1zM12 57h7v1h-7zM40 57h7v1h-7zM48 57h3v1h-3zM8 58h1v1h-1zM11 58h1v1h-1zM18 58h2v1h-2zM39 58h2v1h-2zM46 58h4v1h-4zM6 59h1v1h-1zM10 59h2v1h-2zM19 59h2v1h-2zM38 59h2v1h-2zM47 59h5v1h-5zM6 60h3v1h-3zM10 60h1v1h-1zM20 60h2v1h-2zM38 60h1v1h-1zM48 60h1v1h-1zM50 60h1v1h-1zM8 61h1v1h-1zM10 61h1v1h-1zM13 61h1v1h-1zM17 61h1v1h-1zM20 61h2v1h-2zM38 61h1v1h-1zM42 61h1v1h-1zM45 61h1v1h-1zM48 61h1v1h-1zM50 61h1v1h-1zM7 62h1v1h-1zM10 62h1v1h-1zM13 62h1v1h-1zM17 62h1v1h-1zM20 62h3v1h-3zM35 62h4v1h-4zM42 62h1v1h-1zM45 62h1v1h-1zM48 62h1v1h-1zM51 62h1v1h-1zM7 63h1v1h-1zM10 63h1v1h-1zM13 63h1v1h-1zM17 63h1v1h-1zM20 63h3v1h-3zM35 63h4v1h-4zM42 63h1v1h-1zM45 63h1v1h-1zM48 63h1v1h-1zM51 63h1v1h-1z"
            fill="#060312"
          />
          <path
            d="M53 8h1v1h-1zM52 9h4v1h-4zM52 10h5v1h-5zM53 11h3v1h-3zM54 12h2v1h-2zM54 15h1v1h-1zM45 21h1v1h-1zM48 22h1v1h-1zM15 26h1v1h-1zM14 27h3v1h-3zM14 28h1v1h-1zM16 28h3v1h-3zM13 29h2v1h-2zM17 29h3v1h-3zM29 29h1v1h-1zM13 30h2v1h-2zM17 30h4v1h-4zM30 30h1v1h-1zM33 30h1v1h-1zM13 31h1v1h-1zM18 31h3v1h-3zM30 31h1v1h-1zM32 31h1v1h-1zM36 31h1v1h-1zM13 32h1v1h-1zM18 32h4v1h-4zM27 32h1v1h-1zM30 32h3v1h-3zM36 32h1v1h-1zM45 32h2v1h-2zM12 33h2v1h-2zM19 33h4v1h-4zM27 33h1v1h-1zM29 33h3v1h-3zM34 33h2v1h-2zM43 33h6v1h-6zM12 34h2v1h-2zM17 34h8v1h-8zM27 34h8v1h-8zM40 34h11v1h-11zM12 35h1v1h-1zM17 35h18v1h-18zM40 35h5v1h-5zM47 35h6v1h-6zM12 36h1v1h-1zM16 36h22v1h-22zM40 36h4v1h-4zM48 36h5v1h-5zM12 37h1v1h-1zM15 37h28v1h-28zM49 37h5v1h-5zM11 38h2v1h-2zM14 38h5v1h-5zM23 38h20v1h-20zM50 38h4v1h-4zM11 39h6v1h-6zM24 39h20v1h-20zM50 39h4v1h-4zM11 40h5v1h-5zM25 40h19v1h-19zM51 40h4v1h-4zM11 41h4v1h-4zM26 41h19v1h-19zM52 41h3v1h-3zM9 42h6v1h-6zM25 42h21v1h-21zM48 42h2v1h-2zM10 43h4v1h-4zM27 43h22v1h-22zM11 44h3v1h-3zM27 44h7v1h-7zM46 44h3v1h-3zM8 45h6v1h-6zM27 45h7v1h-7zM46 45h3v1h-3zM8 46h6v1h-6zM26 46h3v1h-3zM31 46h3v1h-3zM46 46h2v1h-2zM6 47h8v1h-8zM26 47h3v1h-3zM32 47h3v1h-3zM46 47h4v1h-4zM8 48h7v1h-7zM25 48h5v1h-5zM31 48h5v1h-5zM45 48h4v1h-4zM10 49h7v1h-7zM22 49h13v1h-13zM36 49h3v1h-3zM43 49h7v1h-7zM8 50h5v1h-5zM14 50h1v1h-1zM16 50h14v1h-14zM35 50h9v1h-9zM45 50h1v1h-1zM47 50h6v1h-6zM7 51h3v1h-3zM11 51h2v1h-2zM14 51h1v1h-1zM16 51h12v1h-12zM31 51h1v1h-1zM35 51h9v1h-9zM45 51h1v1h-1zM47 51h6v1h-6zM10 52h13v1h-13zM24 52h1v1h-1zM30 52h3v1h-3zM35 52h15v1h-15zM9 53h15v1h-15zM30 53h21v1h-21zM12 54h12v1h-12zM29 54h19v1h-19zM11 55h14v1h-14zM29 55h20v1h-20zM10 56h16v1h-16zM28 56h21v1h-21zM8 57h1v1h-1zM10 57h2v1h-2zM19 57h21v1h-21zM47 57h1v1h-1zM7 58h1v1h-1zM9 58h2v1h-2zM12 58h6v1h-6zM20 58h19v1h-19zM41 58h5v1h-5zM7 59h3v1h-3zM12 59h7v1h-7zM21 59h17v1h-17zM40 59h7v1h-7zM9 60h1v1h-1zM11 60h9v1h-9zM22 60h16v1h-16zM39 60h9v1h-9zM49 60h1v1h-1zM51 60h1v1h-1zM9 61h1v1h-1zM11 61h2v1h-2zM14 61h3v1h-3zM18 61h2v1h-2zM22 61h16v1h-16zM39 61h3v1h-3zM43 61h2v1h-2zM46 61h2v1h-2zM49 61h1v1h-1zM8 62h2v1h-2zM11 62h2v1h-2zM14 62h3v1h-3zM18 62h2v1h-2zM23 62h12v1h-12zM39 62h3v1h-3zM43 62h2v1h-2zM46 62h2v1h-2zM49 62h2v1h-2zM8 63h2v1h-2zM11 63h2v1h-2zM14 63h3v1h-3zM18 63h2v1h-2zM23 63h12v1h-12zM39 63h3v1h-3zM43 63h2v1h-2zM46 63h2v1h-2zM49 63h2v1h-2z"
            fill="#242031"
          />
          <path
            d="M51 11h1v1h-1zM55 14h1v1h-1zM52 16h1v1h-1zM46 20h1v1h-1zM46 21h1v1h-1zM13 26h1v1h-1zM18 27h1v1h-1zM38 32h1v1h-1zM50 42h1v1h-1zM53 50h1v1h-1zM50 56h1v1h-1zM51 61h1v1h-1z"
            fill="#4e3c6b"
          />
          <path
            d="M15 28h1v1h-1zM15 29h2v1h-2zM15 30h2v1h-2zM14 31h4v1h-4zM14 32h4v1h-4zM14 33h5v1h-5zM14 34h3v1h-3zM13 35h4v1h-4zM13 36h2v1h-2zM45 36h2v1h-2zM13 37h2v1h-2zM44 37h4v1h-4zM13 38h1v1h-1zM44 38h5v1h-5zM44 39h5v1h-5zM46 40h3v1h-3zM46 41h3v1h-3zM47 42h1v1h-1z"
            fill="#cf8de3"
          />
          <path
            d="M48 14h3v1h-3zM46 15h6v1h-6zM45 16h7v1h-7zM44 17h7v1h-7zM44 18h3v1h-3zM49 18h2v1h-2zM44 19h3v1h-3zM49 19h2v1h-2zM44 20h2v1h-2zM47 20h3v1h-3zM44 21h1v1h-1zM47 21h3v1h-3zM44 22h1v1h-1zM46 22h1v1h-1zM45 23h1v1h-1zM19 39h4v1h-4zM17 40h7v1h-7zM16 41h9v1h-9zM16 42h9v1h-9zM15 43h7v1h-7zM24 43h2v1h-2zM15 44h7v1h-7zM24 44h2v1h-2zM15 45h11v1h-11zM35 45h4v1h-4zM43 45h2v1h-2zM15 46h10v1h-10zM35 46h10v1h-10zM15 47h9v1h-9zM36 47h9v1h-9zM16 48h7v1h-7zM37 48h7v1h-7zM33 50h1v1h-1zM33 51h1v1h-1z"
            fill="#fff8ef"
          />
          <path
            d="M13 50h1v1h-1zM15 50h1v1h-1zM44 50h1v1h-1zM46 50h1v1h-1zM13 51h1v1h-1zM15 51h1v1h-1zM44 51h1v1h-1zM46 51h1v1h-1zM28 52h1v1h-1zM25 53h4v1h-4zM25 54h3v1h-3zM26 55h2v1h-2z"
            fill="#fa6c9c"
          />
          <path
            d="M42 9h1v1h-1zM41 10h1v1h-1zM43 10h1v1h-1zM42 11h1v1h-1zM50 11h1v1h-1zM50 12h3v1h-3zM51 13h3v1h-3zM52 14h2v1h-2zM39 15h1v1h-1zM38 16h1v1h-1zM40 16h1v1h-1zM39 17h1v1h-1zM51 18h1v1h-1zM51 19h1v1h-1zM51 20h1v1h-1zM55 22h1v1h-1zM54 23h1v1h-1zM56 23h1v1h-1zM55 24h1v1h-1zM51 26h1v1h-1zM50 27h3v1h-3zM51 28h1v1h-1z"
            fill="#6bf2d6"
          />
          <path
            d="M42 10h1v1h-1zM39 16h1v1h-1zM44 16h1v1h-1zM51 17h1v1h-1zM50 20h1v1h-1zM50 21h1v1h-1zM47 22h1v1h-1zM55 23h1v1h-1zM44 24h1v1h-1z"
            fill="#c9f8ea"
          />
        </g>
      </svg>
    );
  },
);

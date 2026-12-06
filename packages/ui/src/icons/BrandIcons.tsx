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
    const bgId = `${uid}-inkade-bg`;
    const glowId = `${uid}-inkade-glow`;
    const catId = `${uid}-inkade-cat`;
    const earId = `${uid}-inkade-ear`;
    const irisId = `${uid}-inkade-iris`;
    return (
      <svg
        ref={ref}
        fill="none"
        viewBox="0 0 512 512"
        width="1em"
        height="1em"
        {...getAccessibilityProps(alt, rest)}
        className={className}
        {...rest}
      >
        {alt ? <title>{alt}</title> : null}
        <defs>
          <clipPath id={squircleId}>
            <rect height="512" rx="115" width="512" />
          </clipPath>
          <linearGradient gradientUnits="userSpaceOnUse" id={bgId} x1="40" x2="460" y1="480" y2="30">
            <stop offset="0%" stopColor="#2E2A7C" />
            <stop offset="55%" stopColor="#4338CA" />
            <stop offset="100%" stopColor="#5B54F5" />
          </linearGradient>
          <radialGradient cx="390" cy="126" gradientUnits="userSpaceOnUse" id={glowId} r="142">
            <stop offset="0%" stopColor="#E0E7FF" stopOpacity="0.65" />
            <stop offset="40%" stopColor="#818CF8" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#4F46E5" stopOpacity="0" />
          </radialGradient>
          <linearGradient gradientUnits="userSpaceOnUse" id={catId} x1="80" x2="360" y1="500" y2="210">
            <stop offset="0%" stopColor="#0D0F18" />
            <stop offset="68%" stopColor="#151826" />
            <stop offset="100%" stopColor="#252840" />
          </linearGradient>
          <linearGradient id={earId} x1="0" x2="1" y1="0" y2="1">
            <stop offset="0%" stopColor="#9692FF" />
            <stop offset="100%" stopColor="#6366F1" />
          </linearGradient>
          <radialGradient cx="45%" cy="40%" id={irisId} r="60%">
            <stop offset="0%" stopColor="#4338CA" />
            <stop offset="65%" stopColor="#1E1B6E" />
            <stop offset="100%" stopColor="#110E40" />
          </radialGradient>
        </defs>
        <g clipPath={`url(#${squircleId})`}>
          <rect fill={`url(#${bgId})`} height="512" width="512" />
          <circle cx="390" cy="126" fill={`url(#${glowId})`} r="142" />
          <path
            d="M -20 530 L -20 315 C -2 248 48 166 86 149 C 110 138 148 188 176 245 C 218 242 254 252 282 280 C 330 258 380 245 400 256 C 420 268 410 342 387 408 C 402 454 405 495 402 530 Z"
            fill={`url(#${catId})`}
            stroke="#313554"
            strokeWidth="4"
          />
          <path
            d="M 28 282 C 42 224 68 184 88 172 C 106 168 128 206 144 246 C 102 252 60 264 28 282 Z"
            fill={`url(#${earId})`}
          />
          <path
            d="M 310 293 C 344 278 370 272 384 276 C 394 286 388 334 374 376 C 358 340 336 312 310 293 Z"
            fill={`url(#${earId})`}
          />
          <ellipse cx="116" cy="346" fill="#FEF8EC" rx="55" ry="50" transform="rotate(-10 116 346)" />
          <circle cx="131" cy="340" fill={`url(#${irisId})`} r="34" />
          <circle cx="136" cy="336" fill="#090A1A" r="22" />
          <circle cx="147" cy="322" fill="#FFFFFF" r="9.5" />
          <ellipse cx="292" cy="392" fill="#FEF8EC" rx="46" ry="44" transform="rotate(8 292 392)" />
          <circle cx="305" cy="385" fill={`url(#${irisId})`} r="29" />
          <circle cx="309" cy="381" fill="#090A1A" r="18.5" />
          <circle cx="318" cy="369" fill="#FFFFFF" r="8" />
          <path
            d="M 186 392 C 186 388 214 388 214 392 C 214 398 205 410 200 410 C 195 410 186 398 186 392 Z"
            fill="#6366D9"
          />
          <g transform="translate(390, 126) rotate(222)">
            <rect fill="#FFFFFF" height="20" rx="6" width="56" x="-28" y="48" />
            <path
              d="M -2.8 -75 L -2.8 -19.6 A 10 10 0 1 0 2.8 -19.6 L 2.8 -75 C 14 -45 27 -31 43 -16 L 26 40 L -26 40 L -43 -16 C -27 -31 -14 -45 -2.8 -75 Z"
              fill="#FFFFFF"
            />
          </g>
        </g>
      </svg>
    );
  },
);

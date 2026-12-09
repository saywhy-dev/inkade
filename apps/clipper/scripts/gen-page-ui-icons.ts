import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const ICONS: ReadonlyArray<readonly [string, string, string]> = [
  ["AlertTriangleIcon", "danger-triangle", "alert-triangle"],
  ["ArrowLeftDownIcon", "arrow-left-down", "arrow-left-down"],
  ["ArrowUpRightIcon", "arrow-right-up", "arrow-up-right"],
  ["BookmarkCheckIcon", "bookmark-check", "bookmark-check"],
  ["ChatIcon", "chat-square", "chat"],
  ["ChatPlusIcon", "chat-square-plus", "chat-plus"],
  ["CheckCircleIcon", "check-circle", "check-circle"],
  ["CheckIcon", "check", "check"],
  ["ChevronLeftIcon", "alt-arrow-left", "chevron-left"],
  ["ChevronRightIcon", "alt-arrow-right", "chevron-right"],
  ["CloseIcon", "close", "close"],
  ["CopyIcon", "copy", "copy"],
  ["ExternalLinkIcon", "square-top-down", "external-link"],
  ["EyeOffIcon", "eye-off", "eye-off"],
  ["InfoCircleIcon", "info-circle", "info-circle"],
  ["MinusIcon", "minus", "minus"],
  ["PanelLeftIcon", "sidebar-minimalistic", "panel-left"],
  ["PlusIcon", "add", "plus"],
  ["PrinterIcon", "printer", "printer"],
  ["RotateCcwIcon", "rotate-anticlockwise", "rotate-ccw"],
  ["ScissorsIcon", "scissors", "scissors"],
  ["SendIcon", "plane", "send"],
  ["SparklesIcon", "sparkles", "sparkles"],
  ["TrashIcon", "trash-bin-minimalistic", "trash"],
];

const workspaceRoot = resolve(import.meta.dir, "../../..");
const packagesUiDir = join(workspaceRoot, "packages/ui");
const solarPackageDir = dirname(Bun.resolveSync("@solar-icons/react/package.json", packagesUiDir));

const ATTR_MAP: Record<string, string> = {
  "stroke-width": "strokeWidth",
  "stroke-linecap": "strokeLinecap",
  "stroke-linejoin": "strokeLinejoin",
  "stroke-miterlimit": "strokeMiterlimit",
  "fill-rule": "fillRule",
  "clip-rule": "clipRule",
  "stroke-dasharray": "strokeDasharray",
  "stroke-opacity": "strokeOpacity",
  "fill-opacity": "fillOpacity",
};

function toJsxChildren(markup: string): string {
  const inner = markup.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "");
  return inner
    .replace(/([a-z-]+)="([^"]*)"/g, (_m, name: string, value: string) =>
      `${ATTR_MAP[name] ?? name}="${value.replace(/"/g, "&quot;")}"`,
    )
    .replace(/<(path|circle|rect|ellipse)([^>]*)><\/\1>/g, "<$1$2 />")
    .replace(/<path([^>]*?)>/g, (m, attrs: string) => (m.endsWith("/>") ? m : `<path${attrs}>`))
    .replace(/ \/><(?=path|circle|rect|ellipse)/g, " />\n      <")
    .trim();
}

const parts: string[] = [];
const nameEntries: string[] = [];
for (const [semantic, slug, catalogName] of ICONS) {
  const mod = (await import(
    join(solarPackageDir, "dist/icons/linear", `${slug}.mjs`)
  )) as Record<string, unknown>;
  const exportName = Object.keys(mod).find((k) => k.endsWith("Icon"));
  if (!exportName) throw new Error(`no icon export for ${slug}`);
  const Comp = mod[exportName] as never;
  const markup = renderToStaticMarkup(createElement(Comp, { "aria-hidden": true }) as never);
  const children = toJsxChildren(markup)
    .split(/\n\s*/)
    .join("\n      ");
  nameEntries.push(`  ${semantic}: "${catalogName}",`);
  parts.push(`export const ${semantic}: PageUiIconComponent = createPageUiIcon(
  "${slug}",
  "${semantic}",
  "${catalogName}",
  (
    <>
      ${children}
    </>
  ),
);`);
}

const header = `/**
 * Curated Solar Linear glyph subset for the injected page UI (reader, selection toolbar, region
 * picker, highlight overlay, toasts).
 *
 * Why this file exists: \`@inkade/ui/icons\` resolves semantic names through \`IconPackContext\`, so
 * the *default* pack (\`solar-linear\`, 242 glyphs) can never be tree-shaken away — importing a
 * single semantic icon from the barrel drags the whole pack plus \`@solar-icons/react\` (≈210 KB)
 * into every third-party page the extension touches.
 *
 * The injected overlay has no icon-pack switching today (it always renders the Solar Linear pack
 * through \`DEFAULT_ICON_CONTEXT_VALUE\`), so this module keeps the exact same geometry, class hooks
 * (\`solar\`, \`solar-<name>\`, \`inkade-icon\`, \`inkade-icon--solar-linear\`), size/stroke defaults, and
 * accessibility behaviour, for only the ${ICONS.length} glyphs that are actually rendered.
 *
 * Geometry provenance: \`@solar-icons/react\` v2.8.0 (MIT) \`linear/*\` — regenerate with
 * \`bun run apps/clipper/scripts/gen-page-ui-icons.ts\`. Names are validated against
 * \`INKADE_ICON_NAMES\` (\`@inkade/ui/icons\`) by \`page-ui-icons.test.tsx\`.
 */
import type { InkadeIconName } from "@inkade/ui/icons";
import type React from "react";

export interface PageUiIconProps extends Omit<React.SVGProps<SVGSVGElement>, "color" | "title"> {
  readonly size?: string | number | undefined;
  readonly color?: string | undefined;
  readonly strokeWidth?: string | number | undefined;
  /** Accepted for API parity with \`@inkade/ui\` semantic icons; the Solar Linear pack has no duotone glyphs. */
  readonly duotone?: boolean | undefined;
  readonly alt?: string | undefined;
  readonly title?: string | undefined;
}

export type PageUiIconComponent = React.FunctionComponent<PageUiIconProps>;

function toSizeDimension(size: string | number): string {
  return typeof size === "number" ? \`\${size}px\` : size;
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
    const classes = ["solar", \`solar-\${solarSlug}-linear\`, "inkade-icon", "inkade-icon--solar-linear"];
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

`;

const namesExport = `/**
 * Semantic name of every vendored glyph, checked against the \`@inkade/ui/icons\` catalog at
 * compile time (\`InkadeIconName\`) and at test time (\`INKADE_ICON_NAMES\`).
 */
export const PAGE_UI_ICON_NAMES = {
${nameEntries.join("\n")}
} as const satisfies Record<string, InkadeIconName>;

`;

const target = resolve(import.meta.dir, "../src/content/page-ui-icons.tsx");
writeFileSync(target, `${header}${namesExport}${parts.join("\n\n")}\n`, "utf8");
console.log(`Regenerated ${target} (${ICONS.length} icons)`);

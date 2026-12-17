/**
 * Shared attribute projection for the React Native DOM mocks.
 *
 * React Native drops unstyled props in jsdom unless the mock forwards them, so production styling
 * (glass tints, rims, shadows, safe-area paddings) and accessibility hints are serialized here for
 * component-level assertions against the real screens.
 */

export type MockAnyProps = Record<string, unknown>;
type StyleInput = unknown;

const SERIALIZED_STYLE_ATTR = "data-style";

/** Serializes a React Native `style` prop into a stable JSON string for the DOM mock. */
function serializeMockStyle(style: StyleInput): string | undefined {
  const flattened = flattenMockStyle(style);
  if (Object.keys(flattened).length === 0) return undefined;
  return JSON.stringify(flattened, (_key, value: unknown) => {
    if (
      value !== null &&
      typeof value === "object" &&
      typeof (value as { readonly getValue?: unknown }).getValue === "function"
    ) {
      return (value as { readonly getValue: () => number }).getValue();
    }
    return value;
  });
}

export function flattenMockStyle(style: StyleInput): Record<string, unknown> {
  if (!style) return {};
  if (Array.isArray(style)) {
    const merged: Record<string, unknown> = {};
    for (const item of style) {
      Object.assign(merged, flattenMockStyle(item));
    }
    return merged;
  }
  if (typeof style === "object") {
    return { ...(style as Record<string, unknown>) };
  }
  return {};
}

export function resolveCommonAttrs(props: MockAnyProps): Record<string, unknown> {
  const attrs: Record<string, unknown> = {};
  const serializedStyle = serializeMockStyle(props.style);
  if (serializedStyle !== undefined) attrs[SERIALIZED_STYLE_ATTR] = serializedStyle;
  const serializedContentStyle = serializeMockStyle(props.contentContainerStyle);
  if (serializedContentStyle !== undefined) attrs["data-content-style"] = serializedContentStyle;
  if (typeof props.testID === "string") attrs["data-testid"] = props.testID;
  if (typeof props.accessibilityLabel === "string") attrs["aria-label"] = props.accessibilityLabel;
  if (typeof props.accessibilityHint === "string") {
    attrs["aria-description"] = props.accessibilityHint;
  }
  if (typeof props.accessibilityRole === "string") attrs.role = props.accessibilityRole;
  if (typeof props.accessibilityLiveRegion === "string") {
    attrs["aria-live"] = props.accessibilityLiveRegion;
  }
  if (typeof props.maxFontSizeMultiplier === "number") {
    attrs["data-max-font-size-multiplier"] = String(props.maxFontSizeMultiplier);
  }
  if (props.hitSlop !== undefined && props.hitSlop !== null) {
    attrs["data-hit-slop"] = JSON.stringify(props.hitSlop);
  }
  const state = props.accessibilityState as Record<string, unknown> | undefined;
  if (state) {
    if (typeof state.selected === "boolean") attrs["aria-selected"] = state.selected;
    if (typeof state.checked === "boolean") attrs["aria-checked"] = state.checked;
    if (typeof state.disabled === "boolean") attrs["aria-disabled"] = state.disabled;
    if (typeof state.expanded === "boolean") attrs["aria-expanded"] = state.expanded;
  }
  return attrs;
}

const SVG_PASSTHROUGH_ATTRS = [
  "color",
  "fill",
  "stroke",
  "stopColor",
  "stopOpacity",
  "width",
  "height",
  "viewBox",
] as const;

/** Forwards the handful of SVG paint/size props that assertions need on mocked `<svg>` nodes. */
export function resolveSvgPassthroughAttrs(props: MockAnyProps): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const key of SVG_PASSTHROUGH_ATTRS) {
    const value = props[key];
    if (typeof value === "string" || typeof value === "number") attrs[key] = String(value);
  }
  return attrs;
}

import React, { createContext, forwardRef, useContext, useImperativeHandle } from "react";

type AnyProps = Record<string, unknown>;
type StyleInput = unknown;

const PressableNestingContext = createContext(false);

const recordedWebViewScripts: string[] = [];

export function getRecordedWebViewScripts(): readonly string[] {
  return recordedWebViewScripts;
}

export function clearRecordedWebViewScripts(): void {
  recordedWebViewScripts.length = 0;
}

function flattenStyle(style: StyleInput): Record<string, unknown> {
  if (!style) return {};
  if (Array.isArray(style)) {
    const merged: Record<string, unknown> = {};
    for (const item of style) {
      Object.assign(merged, flattenStyle(item));
    }
    return merged;
  }
  if (typeof style === "object") {
    return { ...(style as Record<string, unknown>) };
  }
  return {};
}

function resolveCommonAttrs(props: AnyProps): Record<string, unknown> {
  const attrs: Record<string, unknown> = {};
  if (typeof props.testID === "string") attrs["data-testid"] = props.testID;
  if (typeof props.accessibilityLabel === "string") attrs["aria-label"] = props.accessibilityLabel;
  if (typeof props.accessibilityRole === "string") attrs.role = props.accessibilityRole;
  const state = props.accessibilityState as Record<string, unknown> | undefined;
  if (state) {
    if (typeof state.selected === "boolean") attrs["aria-selected"] = state.selected;
    if (typeof state.checked === "boolean") attrs["aria-checked"] = state.checked;
    if (typeof state.disabled === "boolean") attrs["aria-disabled"] = state.disabled;
    if (typeof state.expanded === "boolean") attrs["aria-expanded"] = state.expanded;
  }
  return attrs;
}

export class MockAnimatedValue {
  private currentValue: number;

  constructor(initial: number) {
    this.currentValue = initial;
  }

  setValue(next: number): void {
    this.currentValue = next;
  }

  getValue(): number {
    return this.currentValue;
  }

  stopAnimation(cb?: (value: number) => void): void {
    cb?.(this.currentValue);
  }

  interpolate(_config: Record<string, unknown>): MockAnimatedValue {
    return new MockAnimatedValue(this.currentValue);
  }

  addListener(_cb: (state: { readonly value: number }) => void): string {
    return "listener_1";
  }

  removeListener(_id: string): void {}

  removeAllListeners(): void {}
}

interface MockAnimationHandle {
  start(cb?: (result: { readonly finished: boolean }) => void): void;
  stop(): void;
  reset(): void;
}

function makeInstantAnimation(target?: MockAnimatedValue, toValue?: number): MockAnimationHandle {
  return {
    start(cb) {
      if (target && typeof toValue === "number") target.setValue(toValue);
      cb?.({ finished: true });
    },
    stop() {},
    reset() {},
  };
}

function makeCompositeAnimation(anims: readonly MockAnimationHandle[]): MockAnimationHandle {
  return {
    start(cb) {
      for (const anim of anims) anim.start();
      cb?.({ finished: true });
    },
    stop() {
      for (const anim of anims) anim.stop();
    },
    reset() {
      for (const anim of anims) anim.reset();
    },
  };
}

export const MockView = forwardRef<unknown, AnyProps>(function MockView(props, ref) {
  useImperativeHandle(ref, () => ({ measure: () => undefined, focus: () => undefined }));
  const attrs = resolveCommonAttrs(props);
  return React.createElement("div", attrs, props.children as React.ReactNode);
});

export const MockText = forwardRef<unknown, AnyProps>(function MockText(props, ref) {
  useImperativeHandle(ref, () => ({ focus: () => undefined }));
  const attrs = resolveCommonAttrs(props);
  return React.createElement("span", attrs, props.children as React.ReactNode);
});

export const MockPressable = forwardRef<unknown, AnyProps>(function MockPressable(props, ref) {
  useImperativeHandle(ref, () => ({ focus: () => undefined }));
  const insidePressable = useContext(PressableNestingContext);
  const disabled = Boolean(props.disabled);
  const attrs = resolveCommonAttrs(props);
  const rawChildren = props.children;
  const renderedChildren =
    typeof rawChildren === "function"
      ? (rawChildren as (state: { readonly pressed: boolean }) => React.ReactNode)({
          pressed: false,
        })
      : (rawChildren as React.ReactNode);
  const onPress = props.onPress as ((evt?: unknown) => void) | undefined;
  const onPressIn = props.onPressIn as ((evt?: unknown) => void) | undefined;
  const onPressOut = props.onPressOut as ((evt?: unknown) => void) | undefined;
  const onLongPress = props.onLongPress as ((evt?: unknown) => void) | undefined;

  const tag = insidePressable ? "div" : "button";
  const element = React.createElement(
    tag,
    {
      ...attrs,
      ...(tag === "button" ? { type: "button", disabled } : { role: attrs.role ?? "button" }),
      onClick: (event: { stopPropagation?: () => void }) => {
        if (insidePressable) event.stopPropagation?.();
        if (!disabled) onPress?.({});
      },
      onMouseDown: () => {
        if (!disabled) onPressIn?.({});
      },
      onMouseUp: () => {
        if (!disabled) onPressOut?.({});
      },
      onDoubleClick: () => {
        if (!disabled) onLongPress?.({});
      },
    },
    renderedChildren,
  );
  return React.createElement(PressableNestingContext.Provider, { value: true }, element);
});

export const MockTextInput = forwardRef<unknown, AnyProps>(function MockTextInput(props, ref) {
  useImperativeHandle(ref, () => ({
    focus: () => {
      const onFocus = props.onFocus as (() => void) | undefined;
      onFocus?.();
    },
    blur: () => {
      const onBlur = props.onBlur as (() => void) | undefined;
      onBlur?.();
    },
    clear: () => {
      const onChangeText = props.onChangeText as ((text: string) => void) | undefined;
      onChangeText?.("");
    },
    isFocused: () => false,
  }));

  const attrs = resolveCommonAttrs(props);
  const value = typeof props.value === "string" ? props.value : "";
  const placeholder = typeof props.placeholder === "string" ? props.placeholder : undefined;
  const disabled = props.editable === false;
  const onChangeText = props.onChangeText as ((text: string) => void) | undefined;
  const onSubmitEditing = props.onSubmitEditing as ((evt: unknown) => void) | undefined;
  const onFocus = props.onFocus as (() => void) | undefined;
  const onBlur = props.onBlur as (() => void) | undefined;
  const tag = props.multiline ? "textarea" : "input";

  return React.createElement(tag, {
    ...attrs,
    ...(tag === "input" ? { type: props.secureTextEntry ? "password" : "text" } : {}),
    value,
    placeholder,
    disabled,
    onChange: (event: { readonly target: { readonly value: string } }) => {
      onChangeText?.(event.target.value);
    },
    onFocus: () => onFocus?.(),
    onBlur: () => onBlur?.(),
    onKeyDown: (event: { readonly key: string }) => {
      if (event.key === "Enter" && !props.multiline) {
        onSubmitEditing?.({ nativeEvent: { text: value } });
      }
    },
  });
});

export function MockSwitch(props: AnyProps): React.ReactElement {
  const attrs = resolveCommonAttrs(props);
  const checked = Boolean(props.value);
  const disabled = Boolean(props.disabled);
  const onValueChange = props.onValueChange as ((next: boolean) => void) | undefined;
  return React.createElement("input", {
    ...attrs,
    type: "checkbox",
    checked,
    disabled,
    onChange: (event: { readonly target: { readonly checked: boolean } }) => {
      onValueChange?.(event.target.checked);
    },
  });
}

export const MockScrollView = forwardRef<unknown, AnyProps>(function MockScrollView(props, ref) {
  useImperativeHandle(ref, () => ({
    scrollTo: () => undefined,
    scrollToEnd: () => undefined,
  }));
  const attrs = resolveCommonAttrs(props);
  return React.createElement(
    "div",
    attrs,
    props.refreshControl as React.ReactNode,
    props.children as React.ReactNode,
  );
});

export function MockRefreshControl(props: AnyProps): React.ReactElement {
  return React.createElement("div", {
    "data-refreshing": String(Boolean(props.refreshing)),
  });
}

export function MockActivityIndicator(props: AnyProps): React.ReactElement {
  return React.createElement("div", {
    ...resolveCommonAttrs(props),
    role: "progressbar",
  });
}

export function MockModal(props: AnyProps): React.ReactElement | null {
  if (props.visible === false) return null;
  return React.createElement(
    "div",
    { ...resolveCommonAttrs(props), "data-rn-modal": "true" },
    props.children as React.ReactNode,
  );
}

function renderListSlot(slot: unknown): React.ReactNode {
  if (!slot) return null;
  if (typeof slot === "function") {
    return React.createElement(slot as React.ComponentType);
  }
  return slot as React.ReactNode;
}

export function createMockListComponent(endTestId: string): React.ComponentType<AnyProps> {
  return function MockList(props: AnyProps): React.ReactElement {
    const attrs = resolveCommonAttrs(props);
    const data = Array.isArray(props.data) ? props.data : [];
    const renderItem = props.renderItem as
      | ((info: { readonly item: unknown; readonly index: number }) => React.ReactNode)
      | undefined;
    const keyExtractor = props.keyExtractor as ((item: unknown, index: number) => string) | undefined;
    const onEndReached = props.onEndReached as
      | ((info: { readonly distanceFromEnd: number }) => void)
      | undefined;

    const rows =
      data.length > 0 && renderItem
        ? data.map((item, index) => {
            const key = keyExtractor ? keyExtractor(item, index) : String(index);
            return React.createElement(React.Fragment, { key }, renderItem({ item, index }));
          })
        : renderListSlot(props.ListEmptyComponent);

    const endTrigger = onEndReached
      ? React.createElement("button", {
          type: "button",
          "data-testid": endTestId,
          onClick: () => onEndReached({ distanceFromEnd: 0 }),
        })
      : null;

    return React.createElement(
      "div",
      attrs,
      renderListSlot(props.ListHeaderComponent),
      rows,
      renderListSlot(props.ListFooterComponent),
      endTrigger,
    );
  };
}

export const MockFlatList = createMockListComponent("rn-list-end-reached");
export const MockLegendList = createMockListComponent("legend-list-end-reached");

export const MockAnimated = {
  Value: MockAnimatedValue,
  View: MockView,
  Text: MockText,
  ScrollView: MockScrollView,
  timing: (val: MockAnimatedValue, cfg: { readonly toValue?: number }) =>
    makeInstantAnimation(val, cfg?.toValue),
  spring: (val: MockAnimatedValue, cfg: { readonly toValue?: number }) =>
    makeInstantAnimation(val, cfg?.toValue),
  parallel: makeCompositeAnimation,
  sequence: makeCompositeAnimation,
  loop: (_anim: MockAnimationHandle) => makeInstantAnimation(),
  delay: (_ms: number) => makeInstantAnimation(),
  multiply: (a: MockAnimatedValue, _b: MockAnimatedValue) => new MockAnimatedValue(a.getValue()),
  add: (a: MockAnimatedValue, _b: MockAnimatedValue) => new MockAnimatedValue(a.getValue()),
  subtract: (a: MockAnimatedValue, _b: MockAnimatedValue) => new MockAnimatedValue(a.getValue()),
  divide: (a: MockAnimatedValue, _b: MockAnimatedValue) => new MockAnimatedValue(a.getValue()),
  createAnimatedComponent: <T,>(Comp: T): T => Comp,
};

export const MockStyleSheet = {
  hairlineWidth: 0.5,
  absoluteFill: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0 } as const,
  absoluteFillObject: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0 } as const,
  create: <T extends Record<string, unknown>>(styles: T): T => styles,
  flatten: flattenStyle,
};

export const MockPlatform = {
  OS: "ios" as const,
  Version: 18,
  select: <T,>(spec: { readonly ios?: T; readonly android?: T; readonly default?: T }): T | undefined =>
    spec.ios ?? spec.default,
};

export const MockEasing = {
  linear: (t: number) => t,
  ease: (t: number) => t,
  quad: (t: number) => t * t,
  cubic: (t: number) => t * t * t,
  bezier: () => (t: number) => t,
  in: (fn: (t: number) => number) => fn,
  out: (fn: (t: number) => number) => fn,
  inOut: (fn: (t: number) => number) => fn,
};

export const MockWebView = forwardRef<unknown, AnyProps>(function MockWebView(props, ref) {
  useImperativeHandle(ref, () => ({
    injectJavaScript: (script: string) => {
      recordedWebViewScripts.push(script);
    },
    reload: () => undefined,
    stopLoading: () => undefined,
  }));
  const source = props.source as { readonly uri?: string } | undefined;
  return React.createElement("div", {
    ...resolveCommonAttrs(props),
    "data-testid": typeof props.testID === "string" ? props.testID : "rn-webview",
    "data-uri": source?.uri ?? "",
  });
});

function createSvgStub(tag: string): React.ComponentType<AnyProps> {
  return forwardRef<unknown, AnyProps>(function MockSvgNode(props, _ref) {
    return React.createElement(tag, resolveCommonAttrs(props), props.children as React.ReactNode);
  });
}

export const MOCK_SVG_EXPORTS = {
  default: createSvgStub("svg"),
  Svg: createSvgStub("svg"),
  Path: createSvgStub("path"),
  Circle: createSvgStub("circle"),
  Rect: createSvgStub("rect"),
  Defs: createSvgStub("defs"),
  LinearGradient: createSvgStub("linearGradient"),
  Stop: createSvgStub("stop"),
  G: createSvgStub("g"),
  Line: createSvgStub("line"),
  Polyline: createSvgStub("polyline"),
  Polygon: createSvgStub("polygon"),
  Ellipse: createSvgStub("ellipse"),
  ClipPath: createSvgStub("clipPath"),
  Mask: createSvgStub("mask"),
};

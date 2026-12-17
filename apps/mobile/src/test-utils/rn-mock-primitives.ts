import React, {
  createContext,
  forwardRef,
  useContext,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  flattenMockStyle,
  resolveCommonAttrs,
  resolveSvgPassthroughAttrs,
  type MockAnyProps,
} from "./rn-mock-style-attrs.ts";

export type AnyProps = MockAnyProps;

const PressableNestingContext = createContext(false);

const recordedWebViewScripts: string[] = [];

export function getRecordedWebViewScripts(): readonly string[] {
  return recordedWebViewScripts;
}

export function clearRecordedWebViewScripts(): void {
  recordedWebViewScripts.length = 0;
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

export interface MockModalDelayedExitOptions {
  readonly enabled: boolean;
  readonly delayMs?: number | undefined;
}

const modalDelayedExitState: { enabled: boolean; delayMs: number | null } = {
  enabled: false,
  delayMs: null,
};

interface PendingExitFlusher {
  flush(finished: boolean): void;
  cancelTimer(): void;
}

const pendingDelayedExitFlushers = new Set<PendingExitFlusher>();

function registerDelayedExitFlusher(
  onFlush: (finished: boolean) => void,
): PendingExitFlusher {
  let completed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const entry: PendingExitFlusher = {
    flush(finished: boolean) {
      if (completed) return;
      completed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      pendingDelayedExitFlushers.delete(entry);
      onFlush(finished);
    },
    cancelTimer() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      pendingDelayedExitFlushers.delete(entry);
    },
  };
  pendingDelayedExitFlushers.add(entry);
  if (modalDelayedExitState.delayMs !== null) {
    timer = setTimeout(() => entry.flush(true), modalDelayedExitState.delayMs);
  }
  return entry;
}

export function setMockModalDelayedExit(
  options: boolean | MockModalDelayedExitOptions,
): void {
  const enabled = typeof options === "boolean" ? options : options.enabled;
  const delayMs =
    typeof options === "object" && typeof options.delayMs === "number" ? options.delayMs : null;
  modalDelayedExitState.enabled = enabled;
  modalDelayedExitState.delayMs = delayMs;
  if (!enabled) {
    flushPendingMockModalExits();
  }
}

export function flushPendingMockModalExits(): void {
  for (const entry of [...pendingDelayedExitFlushers]) {
    entry.flush(true);
  }
}

export function resetMockModalDelayedExit(): void {
  modalDelayedExitState.enabled = false;
  modalDelayedExitState.delayMs = null;
  for (const entry of [...pendingDelayedExitFlushers]) {
    entry.cancelTimer();
  }
  pendingDelayedExitFlushers.clear();
}

function makeInstantAnimation(target?: MockAnimatedValue, toValue?: number): MockAnimationHandle {
  let activeFlusher: PendingExitFlusher | null = null;
  return {
    start(cb) {
      if (modalDelayedExitState.enabled && cb) {
        activeFlusher = registerDelayedExitFlusher((finished) => {
          activeFlusher = null;
          if (finished && target && typeof toValue === "number") target.setValue(toValue);
          cb({ finished });
        });
        return;
      }
      if (target && typeof toValue === "number") target.setValue(toValue);
      cb?.({ finished: true });
    },
    stop() {
      activeFlusher?.flush(false);
      activeFlusher = null;
    },
    reset() {
      activeFlusher?.cancelTimer();
      activeFlusher = null;
    },
  };
}

function makeCompositeAnimation(anims: readonly MockAnimationHandle[]): MockAnimationHandle {
  let activeFlusher: PendingExitFlusher | null = null;
  return {
    start(cb) {
      for (const anim of anims) anim.start();
      if (modalDelayedExitState.enabled && cb) {
        activeFlusher = registerDelayedExitFlusher((finished) => {
          activeFlusher = null;
          cb({ finished });
        });
        return;
      }
      cb?.({ finished: true });
    },
    stop() {
      for (const anim of anims) anim.stop();
      activeFlusher?.flush(false);
      activeFlusher = null;
    },
    reset() {
      for (const anim of anims) anim.reset();
      activeFlusher?.cancelTimer();
      activeFlusher = null;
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
  const resolvedStyle =
    typeof props.style === "function"
      ? (props.style as (state: { readonly pressed: boolean }) => unknown)({ pressed: false })
      : props.style;
  const attrs = resolveCommonAttrs({ ...props, style: resolvedStyle });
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
  const trackColor = props.trackColor as
    | { readonly false?: unknown; readonly true?: unknown }
    | undefined;
  if (typeof props.thumbColor === "string") attrs["data-thumb-color"] = props.thumbColor;
  if (typeof props.ios_backgroundColor === "string") {
    attrs["data-ios-background-color"] = props.ios_backgroundColor;
  }
  if (typeof trackColor?.false === "string") attrs["data-track-false"] = trackColor.false;
  if (typeof trackColor?.true === "string") attrs["data-track-true"] = trackColor.true;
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
  const isVisible = props.visible !== false;
  const prevVisibleRef = useRef(isVisible);
  const lastChildrenRef = useRef<React.ReactNode>(props.children as React.ReactNode);
  const onDismissRef = useRef(props.onDismiss as (() => void) | undefined);
  onDismissRef.current = props.onDismiss as (() => void) | undefined;
  if (isVisible) {
    lastChildrenRef.current = props.children as React.ReactNode;
  }

  const [exiting, setExiting] = useState(false);
  const activeExitFlusherRef = useRef<PendingExitFlusher | null>(null);

  useEffect(() => {
    const wasVisible = prevVisibleRef.current;
    prevVisibleRef.current = isVisible;

    if (isVisible) {
      activeExitFlusherRef.current?.cancelTimer();
      activeExitFlusherRef.current = null;
      if (exiting) setExiting(false);
      return;
    }

    if (wasVisible && modalDelayedExitState.enabled) {
      setExiting(true);
      activeExitFlusherRef.current?.cancelTimer();
      activeExitFlusherRef.current = registerDelayedExitFlusher((finished) => {
        activeExitFlusherRef.current = null;
        setExiting(false);
        if (finished) onDismissRef.current?.();
      });
    } else if (!modalDelayedExitState.enabled && exiting) {
      setExiting(false);
    }
  }, [exiting, isVisible]);

  useEffect(
    () => () => {
      activeExitFlusherRef.current?.cancelTimer();
      activeExitFlusherRef.current = null;
    },
    [],
  );

  const shouldRenderAsExiting =
    !isVisible && (exiting || (prevVisibleRef.current && modalDelayedExitState.enabled));
  if (!isVisible && !shouldRenderAsExiting) return null;

  return React.createElement(
    "div",
    {
      ...resolveCommonAttrs(props),
      "data-rn-modal": "true",
      ...(shouldRenderAsExiting ? { "data-rn-modal-exiting": "true" } : {}),
    },
    (isVisible ? props.children : lastChildrenRef.current) as React.ReactNode,
  );
}

function renderListSlot(slot: unknown): React.ReactNode {
  if (!slot) return null;
  if (typeof slot === "function") {
    return React.createElement(slot as React.ComponentType);
  }
  return slot as React.ReactNode;
}

function createMockListComponent(endTestId: string): React.ComponentType<AnyProps> {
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
  flatten: flattenMockStyle,
};

export const MockPlatform: {
  OS: "ios" | "android";
  Version: number;
  select: <T>(spec: { readonly ios?: T; readonly android?: T; readonly default?: T }) => T | undefined;
} = {
  OS: "ios",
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
    return React.createElement(
      tag,
      { ...resolveCommonAttrs(props), ...resolveSvgPassthroughAttrs(props) },
      props.children as React.ReactNode,
    );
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

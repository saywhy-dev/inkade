import { InkadeI18nProvider, type InkadeLocale } from "@inkade/i18n";
import type React from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "./bootstrap-dom.ts";

/** Wraps a host element with the canonical i18n provider only (zero SDK / QueryClient). */
export function wrapWithInkadeI18n(
  ui: React.ReactElement,
  locale: InkadeLocale = "en-US",
): React.ReactElement {
  return <InkadeI18nProvider locale={locale}>{ui}</InkadeI18nProvider>;
}

export interface RenderedEditorHost {
  readonly container: HTMLElement;
  readonly root: Root;
  rerender(ui: React.ReactElement): Promise<void>;
  unmount(): Promise<void>;
}

/**
 * Lightweight zero-SDK render harness for `packages/editor-host` React tests:
 * `createRoot` + `InkadeI18nProvider` only, with explicit async `rerender`/`unmount`.
 */
export async function renderWithInkadeI18n(
  ui: React.ReactElement,
  options: {
    readonly container?: HTMLElement | undefined;
    readonly locale?: InkadeLocale | undefined;
  } = {},
): Promise<RenderedEditorHost> {
  const container =
    options.container ??
    document.getElementById("root") ??
    document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const locale = options.locale ?? "en-US";
  const wrap = (node: React.ReactElement): React.ReactElement =>
    wrapWithInkadeI18n(node, locale);

  await act(async () => {
    root.render(wrap(ui));
    await Promise.resolve();
  });

  return {
    container,
    root,
    async rerender(nextUi: React.ReactElement): Promise<void> {
      await act(async () => {
        root.render(wrap(nextUi));
        await Promise.resolve();
      });
    },
    async unmount(): Promise<void> {
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });
    },
  };
}

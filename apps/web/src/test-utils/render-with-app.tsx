import { createRoot } from "./bootstrap-dom.ts";
import { InkadeI18nProvider } from "@inkade/i18n";
import type { InkadeClient } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { ToastProvider } from "@inkade/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HotkeysProvider, type HotkeyPlatform } from "@tanstack/react-hotkeys";
import type React from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { APP_HOTKEYS } from "../features/shell/app-hotkeys.ts";
import { createTestInkadeClient } from "./factories.ts";

export interface RenderWithAppOptions {
  readonly container?: HTMLElement | undefined;
  readonly client?: InkadeClient | undefined;
  readonly queryClient?: QueryClient | undefined;
  readonly hotkeyPlatform?: HotkeyPlatform | undefined;
  readonly hotkeyScopes?: readonly string[] | undefined;
  readonly customHotkeys?: Readonly<Record<string, import("@tanstack/react-hotkeys").Hotkey | null>> | undefined;
}

export interface RenderedAppHandle {
  readonly container: HTMLElement;
  readonly queryClient: QueryClient;
  readonly client: InkadeClient;
  rerender(ui: React.ReactElement): Promise<void>;
  unmount(): Promise<void>;
}

export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: 0,
      },
      mutations: {
        retry: false,
      },
    },
  });
}

const EMPTY_CUSTOM_HOTKEYS: Readonly<Record<string, import("@tanstack/react-hotkeys").Hotkey | null>> = {};
const PLATFORM_DEFAULT_OPTIONS: Readonly<Record<HotkeyPlatform, { readonly platform: HotkeyPlatform }>> = {
  mac: { platform: "mac" },
  windows: { platform: "windows" },
  linux: { platform: "linux" },
};

function wrapWithScopes(node: React.ReactElement, scopes?: readonly string[]): React.ReactElement {
  if (!scopes || scopes.length === 0) return node;
  return scopes.reduceRight<React.ReactElement>(
    (acc, scope) => <HotkeysProvider scope={scope}>{acc}</HotkeysProvider>,
    node,
  );
}

/**
 * Mounts a React element wrapped in Inkade's canonical providers
 * (`QueryClientProvider` + `InkadeSdkProvider` + `InkadeI18nProvider` + `ToastProvider` + `HotkeysProvider`).
 */
export async function renderWithApp(
  ui: React.ReactElement,
  options: RenderWithAppOptions = {},
): Promise<RenderedAppHandle> {
  const queryClient = options.queryClient ?? createTestQueryClient();
  const client = options.client ?? createTestInkadeClient();
  const container = options.container ?? document.getElementById("root") ?? document.body.appendChild(document.createElement("div"));
  const root: Root = createRoot(container);

  const wrap = (node: React.ReactElement): React.ReactElement => (
    <QueryClientProvider client={queryClient}>
      <InkadeSdkProvider client={client}>
        <InkadeI18nProvider>
          <ToastProvider>
            <HotkeysProvider
              appHotkeys={APP_HOTKEYS}
              customHotkeys={options.customHotkeys ?? EMPTY_CUSTOM_HOTKEYS}
              defaultOptions={PLATFORM_DEFAULT_OPTIONS[options.hotkeyPlatform ?? "mac"]}
            >
              {wrapWithScopes(node, options.hotkeyScopes)}
            </HotkeysProvider>
          </ToastProvider>
        </InkadeI18nProvider>
      </InkadeSdkProvider>
    </QueryClientProvider>
  );

  await act(async () => {
    root.render(wrap(ui));
    await Promise.resolve();
  });

  return {
    container,
    queryClient,
    client,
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
      queryClient.clear();
    },
  };
}

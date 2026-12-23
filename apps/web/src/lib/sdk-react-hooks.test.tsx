import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { createInkadeClient, inkadeQueryKeys } from "@inkade/sdk";
import { InkadeSdkProvider, useInkadeClient } from "@inkade/sdk/react";
import { useInkadePublicSite } from "@inkade/client-runtime";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import {
  createRoot,
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { createTestQueryClient } from "../test-utils/render-with-app.tsx";

describe("@inkade/sdk/react mounted provider, cache isolation & hooks", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("InkadeSdkCacheIsolation clears QueryClient cache when client instance or token changes", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalKind: "user",
      workspaceId: "ws_1",
    });

    const clientA = createInkadeClient({
      baseUrl: "http://127.0.0.1:4311",
      token: "tok_user_a",
      fetch: () => Promise.resolve(new Response(JSON.stringify({}), { status: 200 })),
    });
    const clientB = createInkadeClient({
      baseUrl: "http://127.0.0.1:4311",
      token: "tok_user_b",
      fetch: () => Promise.resolve(new Response(JSON.stringify({}), { status: 200 })),
    });

    let observedToken: string | undefined;
    function ClientProbe() {
      const active = useInkadeClient();
      observedToken = active.getConnectionConfig().token;
      return <div data-testid="probe">{observedToken}</div>;
    }

    const root = createRoot(harness.container);
    try {
      await act(async () => {
        root.render(
          <QueryClientProvider client={queryClient}>
            <InkadeSdkProvider client={clientA} queryClient={queryClient}>
              <ClientProbe />
            </InkadeSdkProvider>
          </QueryClientProvider>,
        );
        await Promise.resolve();
      });

      expect(observedToken).toBe("tok_user_a");
      expect(queryClient.getQueryData(inkadeQueryKeys.whoami())).toBeDefined();

      // Switching to a new client identity clears cached queries to prevent cross-account bleed
      await act(async () => {
        root.render(
          <QueryClientProvider client={queryClient}>
            <InkadeSdkProvider client={clientB} queryClient={queryClient}>
              <ClientProbe />
            </InkadeSdkProvider>
          </QueryClientProvider>,
        );
        await Promise.resolve();
      });

      expect(observedToken).toBe("tok_user_b");
      expect(queryClient.getQueryData(inkadeQueryKeys.whoami())).toBeUndefined();
    } finally {
      act(() => {
        root.unmount();
      });
      queryClient.clear();
    }
  });

  it("useInkadePublicSite uses '__none__' queryKey placeholder for undefined slug and fetches when slug is present", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const queryClient = createTestQueryClient();
    const requestedUrls: string[] = [];

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4311",
      fetch: (input: RequestInfo | URL) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        requestedUrls.push(url);
        return Promise.resolve(
          new Response(
            JSON.stringify({
              site: {
                id: "pub_1",
                slug: "garden",
                title: "Digital Garden",
              },
              documents: [],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      },
    });

    function SiteProbe({ slug }: { readonly slug: string | undefined }) {
      const q = useInkadePublicSite(slug);
      return <div data-status={q.fetchStatus}>{q.data?.site?.title ?? "empty"}</div>;
    }

    const root = createRoot(harness.container);
    try {
      await act(async () => {
        root.render(
          <QueryClientProvider client={queryClient}>
            <InkadeSdkProvider client={client}>
              <SiteProbe slug={undefined} />
            </InkadeSdkProvider>
          </QueryClientProvider>,
        );
        await Promise.resolve();
      });

      const cachedKeys = queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.queryKey);
      expect(cachedKeys).toContainEqual(["inkade", "public-site", null]);
      expect(cachedKeys).not.toContainEqual(["inkade", "public-site", "__none__"]);
      expect(cachedKeys).not.toContainEqual(["inkade", "public-site", ""]);
      expect(requestedUrls).toEqual([]);

      await act(async () => {
        root.render(
          <QueryClientProvider client={queryClient}>
            <InkadeSdkProvider client={client}>
              <SiteProbe slug="garden" />
            </InkadeSdkProvider>
          </QueryClientProvider>,
        );
        await Promise.resolve();
      });

      await waitForCondition(() => requestedUrls.length === 1, {
        label: "public site fetched once slug is provided",
      });
      expect(requestedUrls[0]).toContain("/garden");
    } finally {
      act(() => {
        root.unmount();
      });
      queryClient.clear();
    }
  });
});

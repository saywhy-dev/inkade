import { createRequire } from "node:module";
import { resolve } from "node:path";

/**
 * Global Bun test preload hook (`bunfig.toml` -> `[test] preload`).
 *
 * `@base-ui/utils/useIsoLayoutEffect` freezes `typeof document !== "undefined"` at module
 * evaluation time. If a non-DOM unit test runs earlier in the same shard and transitively
 * imports `@inkade/ui`, Base UI permanently binds `useIsoLayoutEffect = noop` for the entire
 * worker process, breaking Portal/Drawer/Dialog mounts in later DOM tests.
 *
 * We prime those modules once under a minimal inert DOM stub (<2ms, zero JSDOM cost) and
 * immediately restore `globalThis` so non-DOM tests still observe `document === undefined`.
 */
async function primeClientLayoutEffects(): Promise<void> {
  if (typeof globalThis.document !== "undefined") {
    return;
  }

  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const prevDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");

  const stubDoc = {
    nodeType: 9,
    oninput: null,
    onchange: null,
    createElement: () => ({ style: {}, setAttribute: () => {}, oninput: () => {} }),
    documentElement: { style: {} },
  };
  const stubWin = {
    document: stubDoc,
    navigator: { userAgent: "bun-test-preload" },
    matchMedia: () => ({
      matches: false,
      media: "",
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  };

  Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: stubWin });
  Object.defineProperty(globalThis, "document", { configurable: true, writable: true, value: stubDoc });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: stubWin.navigator,
  });

  try {
    const uiPkgJson = resolve(import.meta.dirname, "../packages/ui/package.json");
    const uiRequire = createRequire(uiPkgJson);
    const reactDomClientSpecifier = ["react-dom", "client"].join("/");
    const reactDomClientEsmUrl = import.meta.resolve(reactDomClientSpecifier, uiPkgJson);
    await import(reactDomClientEsmUrl);
    uiRequire(reactDomClientSpecifier);

    const baseUiPkgJson = uiRequire.resolve(["@base-ui", "react", "package.json"].join("/"));
    const baseUiRequire = createRequire(baseUiPkgJson);
    const isoSpecifier = ["@base-ui", "utils", "useIsoLayoutEffect"].join("/");
    const isoEsmUrl = import.meta.resolve(isoSpecifier, baseUiPkgJson);
    await import(isoEsmUrl);
    baseUiRequire(isoSpecifier);
  } catch {
    // Ignore if @base-ui/utils is absent in minimal environments.
  } finally {
    const restore = (key: string, desc: PropertyDescriptor | undefined): void => {
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    };
    restore("window", prevWindow);
    restore("document", prevDocument);
    restore("navigator", prevNavigator);
  }
}

await primeClientLayoutEffects();

import type React from "react";
import { lazy } from "react";

export function lazyNamed<TModule extends Record<string, unknown>, TKey extends keyof TModule>(
  importer: () => Promise<TModule>,
  exportName: TKey,
): React.LazyExoticComponent<
  TModule[TKey] extends React.ComponentType<infer P>
    ? React.ComponentType<P>
    : React.ComponentType<Record<string, never>>
> {
  return lazy(async () => {
    const mod = await importer();
    return {
      default: mod[exportName] as TModule[TKey] extends React.ComponentType<infer P>
        ? React.ComponentType<P>
        : React.ComponentType<Record<string, never>>,
    };
  });
}

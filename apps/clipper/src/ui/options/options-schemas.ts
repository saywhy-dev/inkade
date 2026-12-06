import { z } from "zod";
import { DEFAULT_CLIPPER_SETTINGS, normalizeServerUrl } from "../../shared/storage/settings.ts";
import type { ClipperSettings } from "../../shared/storage/types.ts";
import type { ClipperTranslateFn } from "../shared/clipper-ui-helpers.ts";

export interface ConnectionFormValues {
  serverUrl: string;
  webAppUrl: string;
  token: string;
}

export type OptionsCaptureSettings = Omit<
  ClipperSettings,
  "serverUrl" | "webAppUrl" | "token" | "aiProvider"
>;

export function pickOptionsCaptureSettings(settings: ClipperSettings): OptionsCaptureSettings {
  const { serverUrl: _serverUrl, webAppUrl: _webAppUrl, token: _token, aiProvider: _ai, ...rest } =
    settings;
  return {
    ...rest,
    defaultTags: [...rest.defaultTags],
    disabledToolbarDomains: [...rest.disabledToolbarDomains],
  };
}

export const INITIAL_CAPTURE_SETTINGS: OptionsCaptureSettings = pickOptionsCaptureSettings(
  DEFAULT_CLIPPER_SETTINGS,
);

export function createOptionsConnectionSchema(t: ClipperTranslateFn) {
  return z.object({
    serverUrl: z
      .string()
      .trim()
      .min(1, t("validation.required"))
      .refine(
        (val) => {
          const normalized = normalizeServerUrl(val);
          return Boolean(normalized && z.url().safeParse(normalized).success);
        },
        { message: t("validation.urlInvalid") },
      ),
    webAppUrl: z
      .string()
      .refine(
        (val) => !val.trim() || z.url().safeParse(normalizeServerUrl(val)).success,
        { message: t("validation.urlInvalid") },
      ),
    token: z.string().trim().min(1, t("clipper.optionsTokenRequiredError")),
  });
}

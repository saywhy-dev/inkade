import type { ClipperSettings } from "../../shared/storage/types.ts";
import type { ClipperConnectionDetail } from "./ClipperShellHeader.tsx";
import { launchClipperPairingFlow } from "./clipper-ui-helpers.ts";

const AUTH_EXPIRED_ERROR_PATTERN = /401|unauthoriz|token|auth|登录|令牌/i;

export function isClipperAuthExpiredError(error: string | undefined): boolean {
  return Boolean(error && AUTH_EXPIRED_ERROR_PATTERN.test(error));
}

export function buildClipperAuthRepairDetail(params: {
  readonly error: string;
  readonly settings: Pick<ClipperSettings, "serverUrl" | "webAppUrl">;
}): Pick<ClipperConnectionDetail, "authExpired" | "onOneClickPair"> {
  return {
    authExpired: isClipperAuthExpiredError(params.error),
    onOneClickPair: () =>
      void launchClipperPairingFlow({
        serverUrl: params.settings.serverUrl,
        webAppUrl: params.settings.webAppUrl,
        probeLocal: true,
      }),
  };
}

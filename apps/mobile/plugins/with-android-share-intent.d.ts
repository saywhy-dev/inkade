export const SHARE_HELPER_COMMENT: string;
export const SHARE_STAGING_DIR_NAME: string;
export const SHARE_STAGING_TTL_MS: number;
export const MAX_STAGED_TEXT_CHARS: number;

export function patchMainActivityForStagedShare(source: string): string;

export default function withAndroidShareIntent<T>(config: T): T;

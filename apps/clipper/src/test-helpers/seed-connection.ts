import { applyClipperConnectionChange } from "../core/connection-gate.ts";
import type { ClipperSettings } from "../shared/storage/types.ts";
import {
  loadClipperSettings,
  saveClipperSettings as persistClipperSettingsPatch,
} from "../shared/storage/settings.ts";

/**
 * Test-only setup helper. Connection seeds must use the same background gate as production, while
 * unrelated preference patches keep using the plain writer.
 */
export async function saveClipperSettingsForTests(
  next: Partial<ClipperSettings>,
): Promise<ClipperSettings> {
  if (next.serverUrl === undefined && next.token === undefined) {
    return persistClipperSettingsPatch(next);
  }
  const current = await loadClipperSettings();
  const { serverUrl = current.serverUrl, webAppUrl, token = "", ...settingsPatch } = next;
  const result = await applyClipperConnectionChange({
    serverUrl,
    ...(webAppUrl === undefined ? {} : { webAppUrl }),
    token,
    settingsPatch,
    // Seeding never needs a destructive decision: the default seal is always recoverable.
    disposition: "archive",
  });
  if (!result.ok) throw new Error(`failed to seed clipper connection: ${result.error}`);
  return result.settings;
}

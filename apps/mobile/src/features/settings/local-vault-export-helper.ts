import { ignoreExpectedError } from "@inkade/core";
import { exportLocalVaultBackupZip } from "../../storage/local-vault-zip-export.ts";
import type { LocalVaultSession } from "../../api/local-vault-session.ts";

export interface LocalVaultZipExportSummary {
  readonly filename: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly completeness: "complete" | "partial";
  readonly missingBlobs: readonly string[];
  readonly warnings: readonly string[];
  readonly persisted: boolean;
  readonly persistError?: string | undefined;
  readonly persistErrorKind?: "storage_unavailable" | "io_error" | undefined;
}

function isExpoFileSystemUnavailableError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return (
    (message.includes("expo-file-system") && /cannot find (?:module|package)|unavailable/i.test(message)) ||
    message.includes("react-native/Libraries") ||
    message.includes("Paths.document")
  );
}

/**
 * Exports a portable backup ZIP for the active standalone local vault and writes
 * it under `Paths.document/inkade-local-vaults/<vaultId>/backups/` when the native
 * filesystem runtime is available. Never reports persistence success when writing fails.
 */
export async function exportAndPersistLocalVaultZip(
  session: LocalVaultSession,
): Promise<LocalVaultZipExportSummary> {
  const exported = await exportLocalVaultBackupZip({
    vaultId: session.vaultId,
    stores: session.stores,
    blobs: session.blobs,
  });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filename = `inkade-local-vault-${stamp}.zip`;
  let persisted = false;
  let persistError: string | undefined;
  let persistErrorKind: "storage_unavailable" | "io_error" | undefined;
  try {
    const fs = await import("expo-file-system");
    if (!fs?.Paths?.document || typeof fs.Directory !== "function" || typeof fs.File !== "function") {
      throw new Error("expo-file-system runtime unavailable");
    }
    const parts = session.blobs.paths.backupsDir.split("/").filter(Boolean);
    const dir = new fs.Directory(fs.Paths.document, ...parts);
    if (!dir.exists) {
      dir.create({ intermediates: true, idempotent: true });
    }
    const file = new fs.File(fs.Paths.document, ...parts, filename);
    await file.write(exported.bytes);
    persisted = true;
  } catch (err) {
    if (isExpoFileSystemUnavailableError(err)) {
      ignoreExpectedError(err, "storage_unavailable");
      persistErrorKind = "storage_unavailable";
    } else {
      persistErrorKind = "io_error";
      console.warn("[local-vault-export] Failed persisting backup ZIP to filesystem:", err);
    }
    persistError = err instanceof Error ? err.message : String(err);
  }
  return {
    filename,
    byteSize: exported.bytes.byteLength,
    sha256: exported.sha256,
    completeness: exported.completeness,
    missingBlobs: exported.missingBlobs,
    warnings: exported.warnings,
    persisted,
    ...(persistError ? { persistError } : {}),
    ...(persistErrorKind ? { persistErrorKind } : {}),
  };
}

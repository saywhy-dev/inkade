import type { MirrorFileSystem } from "./markdown-mirror.ts";

export interface TauriMirrorInvoker {
  invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T>;
}

/**
 * Real desktop directory filesystem backed by the Tauri host. `authorizeRoot` accepts only a
 * session-scoped handle returned by the native `pick_directory` command; the host pins every
 * later path to that canonicalized root and rejects symlinks.
 */
export interface DesktopMirrorFileSystem extends MirrorFileSystem {
  authorizeRoot(handle: string): Promise<string>;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Invalid desktop mirror IPC field "${field}": expected a non-empty string.`);
  }
  return value;
}

/** Lexically normalizes an absolute POSIX path, rejecting traversal above the filesystem root. */
function normalizeAbsoluteMirrorPath(path: string): string | null {
  const normalized = path.replace(/\\/g, "/");
  if (!normalized.startsWith("/")) return null;
  const segments: string[] = [];
  for (const segment of normalized.split("/")) {
    if (segment.length === 0 || segment === ".") continue;
    if (segment === "..") {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return `/${segments.join("/")}`;
}

/** Clears all session-authorized mirror roots and picker handles on the Tauri host (safe no-op without runtime). */
export async function clearTauriMirrorAuthorizedState(
  runtime: TauriMirrorInvoker | null,
): Promise<void> {
  if (!runtime) return;
  await runtime.invoke("mirror_clear_authorized_state");
}

export function createTauriMirrorFileSystem(runtime: TauriMirrorInvoker): DesktopMirrorFileSystem {
  const authorizedRoots = new Set<string>();

  const requireAuthorized = (path: string): void => {
    if (authorizedRoots.size === 0) {
      throw new Error("Mirror directory has not been authorized for this session.");
    }
    const normalized = normalizeAbsoluteMirrorPath(path);
    const inside =
      normalized !== null &&
      [...authorizedRoots].some((root) => {
        const cleanRoot = normalizeAbsoluteMirrorPath(root)?.replace(/\/+$/, "") ?? root;
        return normalized === cleanRoot || normalized.startsWith(`${cleanRoot}/`);
      });
    if (!inside) {
      throw new Error(`Refusing desktop mirror access outside the authorized directory: ${path}`);
    }
  };

  return {
    async authorizeRoot(handle) {
      const trimmed = handle.trim();
      if (!trimmed) throw new Error("Mirror directory picker handle must be non-empty.");
      const canonical = requireString(
        await runtime.invoke("mirror_authorize_root", { handle: trimmed }),
        "root",
      );
      authorizedRoots.add(canonical);
      return canonical;
    },
    async mkdir(dirPath, _options) {
      requireAuthorized(dirPath);
      await runtime.invoke("mirror_mkdir", { path: dirPath });
    },
    async readFile(filePath) {
      requireAuthorized(filePath);
      const content = await runtime.invoke<string | null>("mirror_read_file", { path: filePath });
      if (content === null) return null;
      if (typeof content !== "string") {
        throw new Error(`Invalid desktop mirror IPC field "content" for ${filePath}.`);
      }
      return content;
    },
    async writeFile(filePath, content) {
      requireAuthorized(filePath);
      await runtime.invoke("mirror_write_file", { path: filePath, content });
    },
    async unlink(filePath) {
      requireAuthorized(filePath);
      await runtime.invoke("mirror_unlink", { path: filePath });
    },
    async rename(fromPath, toPath) {
      requireAuthorized(fromPath);
      requireAuthorized(toPath);
      await runtime.invoke("mirror_rename", { from: fromPath, to: toPath });
    },
  };
}

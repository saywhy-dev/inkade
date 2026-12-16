import type { MirrorFileSystem } from "./markdown-mirror.ts";

export interface TauriMirrorInvoker {
  invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T>;
}

/**
 * Real desktop directory filesystem backed by the Tauri host. `authorizeRoot` must be called
 * before any other operation; the host pins every later path to that canonicalized root.
 */
export interface DesktopMirrorFileSystem extends MirrorFileSystem {
  authorizeRoot(root: string): Promise<string>;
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
    async authorizeRoot(root) {
      const trimmed = root.trim();
      if (!trimmed) throw new Error("Mirror target directory must be non-empty.");
      const canonical = requireString(
        await runtime.invoke("mirror_authorize_root", { path: trimmed }),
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
  };
}

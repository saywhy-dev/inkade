import { ignoreExpectedError } from "@inkade/core";

export interface ShareTextApi {
  readonly share?: (content: {
    readonly message?: string;
    readonly url?: string;
    readonly title?: string;
  }) => Promise<{ readonly action?: string | undefined } | undefined>;
  readonly dismissedAction?: string | undefined;
}

export interface MarkdownFileSystemLike {
  readonly Paths?: {
    readonly document?: unknown;
    readonly cache?: unknown;
  } | undefined;
  readonly File?: (new (...parts: unknown[]) => {
    readonly uri: string;
    create?: (options?: { readonly overwrite?: boolean; readonly intermediates?: boolean }) => void;
    write?: (content: string | Uint8Array) => Promise<void> | void;
    delete?: () => void;
  }) | undefined;
  readonly StorageAccessFramework?: {
    readonly requestDirectoryPermissionsAsync?: () => Promise<{
      readonly granted: boolean;
      readonly directoryUri?: string;
    }>;
    readonly createFileAsync?: (
      parentUri: string,
      fileName: string,
      mimeType: string,
    ) => Promise<string>;
  } | undefined;
  readonly writeAsStringAsync?: ((fileUri: string, contents: string) => Promise<void>) | undefined;
}

export interface OptionalSharingModule {
  readonly isAvailableAsync?: () => Promise<boolean>;
  readonly shareAsync?: (
    url: string,
    options?: {
      readonly mimeType?: string;
      readonly dialogTitle?: string;
      readonly UTI?: string;
    },
  ) => Promise<void>;
}

export type ShareMarkdownTextResult =
  | { readonly status: "shared" }
  | { readonly status: "cancelled" }
  | { readonly status: "unsupported" }
  | { readonly status: "failed" };

export type ExportMarkdownFileResult =
  | { readonly status: "exported"; readonly filename: string; readonly fileUri: string }
  | { readonly status: "cancelled"; readonly filename: string; readonly fileUri?: string | undefined }
  | { readonly status: "unsupported"; readonly filename: string; readonly fileUri?: string | undefined }
  | { readonly status: "failed"; readonly filename: string };

const MAX_FILENAME_STEM_LENGTH = 80;

/**
 * Produces a filesystem-safe `.md` filename across iOS, Android SAF, and desktop shells.
 */
export function sanitizeMarkdownFilename(rawTitle: string): string {
  const withoutExt = rawTitle.trim().replace(/\.md$/i, "");
  const cleaned = withoutExt
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, MAX_FILENAME_STEM_LENGTH)
    .replace(/^[.\s]+|[.\s]+$/g, "");
  const stem = cleaned.length > 0 ? cleaned : "inkade-note";
  return `${stem}.md`;
}

function isDismissedShareResult(
  result: unknown,
  dismissedAction: string | undefined,
): boolean {
  if (!result || typeof result !== "object") return false;
  const action = (result as { readonly action?: unknown }).action;
  if (typeof action !== "string") return false;
  return dismissedAction ? action === dismissedAction : action === "dismissedAction";
}

function isAbortLikeError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = (error as { readonly name?: unknown }).name;
  const message = (error as { readonly message?: unknown }).message;
  if (name === "AbortError") return true;
  if (typeof message === "string" && /cancel|dismiss|abort/i.test(message)) return true;
  return false;
}

/**
 * Shares plain Markdown text via the native share sheet without touching the clipboard.
 * Dismissing or cancelling returns `status: "cancelled"` instead of pretending success.
 */
export async function shareMarkdownAsText(input: {
  readonly title: string;
  readonly markdown: string;
  readonly shareApi: ShareTextApi | null | undefined;
}): Promise<ShareMarkdownTextResult> {
  if (typeof input.shareApi?.share !== "function") {
    return { status: "unsupported" };
  }
  const filename = sanitizeMarkdownFilename(input.title);
  try {
    const result = await input.shareApi.share({
      message: input.markdown,
      title: filename,
    });
    if (isDismissedShareResult(result, input.shareApi.dismissedAction)) {
      return { status: "cancelled" };
    }
    return { status: "shared" };
  } catch (error) {
    if (isAbortLikeError(error)) {
      return { status: "cancelled" };
    }
    ignoreExpectedError(error, "unsupported_platform");
    return { status: "failed" };
  }
}

interface WrittenLocalMarkdownFile {
  readonly uri: string;
  readonly cleanup: () => void;
}

async function tryWriteLocalMarkdownFile(
  fs: MarkdownFileSystemLike,
  filename: string,
  markdown: string,
): Promise<WrittenLocalMarkdownFile | null> {
  const targetDir = fs.Paths?.document ?? fs.Paths?.cache;
  if (typeof fs.File !== "function" || !targetDir) {
    return null;
  }
  const file = new fs.File(targetDir, filename);
  if (typeof file.create === "function") {
    try {
      file.create({ overwrite: true, intermediates: true });
    } catch (error) {
      ignoreExpectedError(error, "unsupported_platform");
    }
  }
  if (typeof file.write !== "function") {
    return null;
  }
  await file.write(markdown);
  return {
    uri: file.uri,
    cleanup: () => {
      if (typeof file.delete !== "function") return;
      try {
        file.delete();
      } catch (error) {
        ignoreExpectedError(error, "cleanup_best_effort");
      }
    },
  };
}

/**
 * Writes a real `.md` file through Expo FileSystem, then exports it via Android SAF,
 * an optional native Sharing adapter, or iOS file URL Share. Never touches the clipboard,
 * verifies a real export channel exists before writing local files, and never reports
 * success on cancel/dismiss or when the runtime lacks file export capability.
 */
export async function exportMarkdownAsLocalFile(input: {
  readonly title: string;
  readonly markdown: string;
  readonly platformOs: string;
  readonly fileSystemLoader: () => Promise<MarkdownFileSystemLike>;
  readonly sharingLoader?: (() => Promise<OptionalSharingModule | null>) | undefined;
  readonly shareApi?: ShareTextApi | null | undefined;
}): Promise<ExportMarkdownFileResult> {
  const filename = sanitizeMarkdownFilename(input.title);
  let fs: MarkdownFileSystemLike;
  try {
    fs = await input.fileSystemLoader();
  } catch (error) {
    ignoreExpectedError(error, "unsupported_platform");
    return { status: "unsupported", filename };
  }

  // Android StorageAccessFramework writes directly to a user-chosen `.md` document.
  const saf = fs.StorageAccessFramework;
  if (
    input.platformOs === "android" &&
    typeof saf?.requestDirectoryPermissionsAsync === "function" &&
    typeof saf?.createFileAsync === "function" &&
    typeof fs.writeAsStringAsync === "function"
  ) {
    try {
      const permission = await saf.requestDirectoryPermissionsAsync();
      if (!permission.granted || !permission.directoryUri) {
        return { status: "cancelled", filename };
      }
      const safUri = await saf.createFileAsync(permission.directoryUri, filename, "text/markdown");
      await fs.writeAsStringAsync(safUri, input.markdown);
      return { status: "exported", filename, fileUri: safUri };
    } catch (error) {
      if (isAbortLikeError(error)) {
        return { status: "cancelled", filename };
      }
      ignoreExpectedError(error, "unsupported_platform");
      return { status: "failed", filename };
    }
  }

  // Pre-verify an export channel BEFORE writing any local sandbox file so unsupported
  // platforms never leave orphaned `.md` files behind.
  let activeSharing: OptionalSharingModule | null = null;
  if (input.sharingLoader) {
    try {
      const sharing = await input.sharingLoader();
      if (sharing && typeof sharing.shareAsync === "function") {
        const available =
          typeof sharing.isAvailableAsync === "function"
            ? await sharing.isAvailableAsync()
            : true;
        if (available) {
          activeSharing = sharing;
        }
      }
    } catch (error) {
      ignoreExpectedError(error, "unsupported_platform");
    }
  }
  const canShareViaIosSheet =
    input.platformOs === "ios" && typeof input.shareApi?.share === "function";

  if (!activeSharing && !canShareViaIosSheet) {
    return { status: "unsupported", filename };
  }

  let writtenFile: WrittenLocalMarkdownFile | null = null;
  try {
    writtenFile = await tryWriteLocalMarkdownFile(fs, filename, input.markdown);
  } catch (error) {
    ignoreExpectedError(error, "unsupported_platform");
    return { status: "failed", filename };
  }
  if (!writtenFile) {
    return { status: "unsupported", filename };
  }

  if (activeSharing && typeof activeSharing.shareAsync === "function") {
    try {
      await activeSharing.shareAsync(writtenFile.uri, {
        mimeType: "text/markdown",
        dialogTitle: filename,
        UTI: "net.daringfireball.markdown",
      });
      return { status: "exported", filename, fileUri: writtenFile.uri };
    } catch (error) {
      writtenFile.cleanup();
      if (isAbortLikeError(error)) {
        return { status: "cancelled", filename };
      }
      ignoreExpectedError(error, "unsupported_platform");
      return { status: "failed", filename };
    }
  }

  if (canShareViaIosSheet && input.shareApi?.share) {
    try {
      const result = await input.shareApi.share({ url: writtenFile.uri, title: filename });
      if (isDismissedShareResult(result, input.shareApi.dismissedAction)) {
        writtenFile.cleanup();
        return { status: "cancelled", filename };
      }
      return { status: "exported", filename, fileUri: writtenFile.uri };
    } catch (error) {
      writtenFile.cleanup();
      if (isAbortLikeError(error)) {
        return { status: "cancelled", filename };
      }
      ignoreExpectedError(error, "unsupported_platform");
      return { status: "failed", filename };
    }
  }

  writtenFile.cleanup();
  return { status: "unsupported", filename };
}

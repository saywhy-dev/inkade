import { sanitizeSerializedMarkdown } from "@inkade/core/pure";
import { EditorState } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDebounceCallback } from "usehooks-ts";
import { sanitizeMarkdownRawHtml } from "../../core/html-sanitize.ts";
import type { AdeInlineActionSelection } from "../menus/AdeInlineActionMenu.tsx";
import type { TriggerMatch } from "../types.ts";

export interface ArticleMarkdownEmitter {
  readonly emitDebounced: (activeEditor: Editor) => void;
  readonly cancel: () => void;
  readonly flushEditor: (activeEditor: Editor) => void;
  readonly isPending: () => boolean;
}

export interface UseArticleEditorSyncOptions {
  readonly docId: string;
  readonly docVersion: number;
  readonly incomingMarkdown: string;
  readonly serverSyncToken: string | number | undefined;
  readonly hasVersionConflict: boolean;
  readonly isDirty: boolean;
  readonly readOnly: boolean;
  readonly mode: "rich" | "source";
  readonly sourceDraft: string;
  readonly setSourceDraft: (next: string) => void;
  readonly editor: Editor | null;
  readonly onChangeMarkdown?: ((markdown: string) => void) | undefined;
  readonly onUploadFile?:
    | ((file: File) => Promise<{ readonly url: string; readonly filename: string }>)
    | undefined;
  readonly onUploadError?: ((error: unknown, file: File) => void) | undefined;
  readonly onChangeMarkdownRef: React.RefObject<((markdown: string) => void) | undefined>;
  readonly lastEmittedMarkdownRef: React.RefObject<string>;
  readonly markdownEmitterRef: React.RefObject<ArticleMarkdownEmitter | null>;
  readonly fileInsertRef: React.RefObject<(files: File[], pos?: number) => void>;
  readonly clearTrigger: () => void;
  readonly triggerMatchRef: React.RefObject<TriggerMatch | null>;
  readonly setAiSelectionRange: (next: AdeInlineActionSelection | null) => void;
  readonly setLookupSelectionRange: (next: AdeInlineActionSelection | null) => void;
}

export function useArticleEditorSync({
  docId,
  docVersion,
  incomingMarkdown,
  serverSyncToken,
  hasVersionConflict,
  isDirty,
  readOnly,
  mode,
  sourceDraft,
  setSourceDraft,
  editor,
  onChangeMarkdown,
  onUploadFile,
  onUploadError,
  onChangeMarkdownRef,
  lastEmittedMarkdownRef,
  markdownEmitterRef,
  fileInsertRef,
  clearTrigger,
  triggerMatchRef,
  setAiSelectionRange,
  setLookupSelectionRange,
}: UseArticleEditorSyncOptions) {
  const [uploading, setUploading] = useState(false);

  const lastDocIdRef = useRef<string>(docId);
  const lastVersionRef = useRef<number>(docVersion);
  const lastSyncedServerTokenRef = useRef<string | number | undefined>(serverSyncToken);
  const lastSyncedServerMarkdownRef = useRef<string>(incomingMarkdown);
  const lastLoadedEditorMarkdownRef = useRef<string | null>(null);
  const latestSyncPropsRef = useRef({
    docId,
    isDirty,
    readOnly,
    onChangeMarkdown,
    onUploadError,
  });
  const unmountedRef = useRef(false);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
    };
  }, []);

  useEffect(() => {
    if (editor && !editor.isDestroyed && lastLoadedEditorMarkdownRef.current === null) {
      lastLoadedEditorMarkdownRef.current = sanitizeSerializedMarkdown(editor.getMarkdown());
    }
  }, [editor]);

  useEffect(() => {
    latestSyncPropsRef.current = {
      docId,
      isDirty,
      readOnly,
      onChangeMarkdown,
      onUploadError,
    };
  });

  const pendingEmitRef = useRef(false);
  const shouldSkipUnchangedEmit = useCallback(
    (md: string): boolean =>
      md === lastLoadedEditorMarkdownRef.current &&
      lastEmittedMarkdownRef.current === lastSyncedServerMarkdownRef.current,
    [lastEmittedMarkdownRef],
  );
  const handleDebouncedEmit = useCallback(
    (activeEditor: Editor) => {
      pendingEmitRef.current = false;
      if (activeEditor.isDestroyed) return;
      const md = sanitizeSerializedMarkdown(activeEditor.getMarkdown());
      if (shouldSkipUnchangedEmit(md)) {
        return;
      }
      if (md !== lastEmittedMarkdownRef.current) {
        lastEmittedMarkdownRef.current = md;
        onChangeMarkdownRef.current?.(md);
      }
    },
    [lastEmittedMarkdownRef, onChangeMarkdownRef, shouldSkipUnchangedEmit],
  );

  const rawDebouncedEmit = useDebounceCallback(handleDebouncedEmit, 260);
  const markdownEmitter = useMemo<ArticleMarkdownEmitter>(
    () => ({
      emitDebounced: (activeEditor: Editor) => {
        pendingEmitRef.current = true;
        rawDebouncedEmit(activeEditor);
      },
      cancel: () => {
        pendingEmitRef.current = false;
        rawDebouncedEmit.cancel();
      },
      flushEditor: (activeEditor: Editor) => {
        pendingEmitRef.current = false;
        rawDebouncedEmit.cancel();
        handleDebouncedEmit(activeEditor);
      },
      isPending: () => pendingEmitRef.current,
    }),
    [handleDebouncedEmit, rawDebouncedEmit],
  );

  useEffect(() => {
    markdownEmitterRef.current = markdownEmitter;
    return () => {
      if (markdownEmitterRef.current === markdownEmitter) {
        markdownEmitterRef.current = null;
      }
    };
  }, [markdownEmitter, markdownEmitterRef]);

  const flushMarkdown = useCallback((): string => {
    markdownEmitter.cancel();
    if (mode === "source") {
      lastEmittedMarkdownRef.current = sourceDraft;
      return sourceDraft;
    }
    if (!editor) return lastEmittedMarkdownRef.current;
    const md = sanitizeSerializedMarkdown(editor.getMarkdown());
    if (shouldSkipUnchangedEmit(md)) {
      return lastEmittedMarkdownRef.current;
    }
    if (md !== lastEmittedMarkdownRef.current) {
      lastEmittedMarkdownRef.current = md;
      setSourceDraft(md);
      onChangeMarkdownRef.current?.(md);
    }
    return md;
  }, [editor, lastEmittedMarkdownRef, markdownEmitter, mode, onChangeMarkdownRef, setSourceDraft, shouldSkipUnchangedEmit, sourceDraft]);

  const handleFileInsert = useCallback(
    async (file: File, pos?: number): Promise<void> => {
      if (unmountedRef.current || !editor || editor.isDestroyed || latestSyncPropsRef.current.readOnly) {
        return;
      }
      setUploading(true);
      try {
        if (onUploadFile) {
          const uploaded = await onUploadFile(file);
          if (
            unmountedRef.current ||
            !editor ||
            editor.isDestroyed ||
            latestSyncPropsRef.current.readOnly
          ) {
            return;
          }
          const clampedPos =
            typeof pos === "number"
              ? Math.min(Math.max(0, pos), editor.state.doc.content.size)
              : undefined;
          if (file.type.startsWith("image/")) {
            const chain = editor.chain().focus();
            if (typeof clampedPos === "number") {
              chain.insertContentAt(clampedPos, {
                type: "image",
                attrs: { src: uploaded.url, alt: uploaded.filename },
              });
            } else {
              chain.setImage({ src: uploaded.url, alt: uploaded.filename });
            }
            chain.run();
          } else {
            const snippet = `[${uploaded.filename}](${uploaded.url})`;
            const chain = editor.chain().focus();
            if (typeof clampedPos === "number") {
              chain
                .insertContentAt(clampedPos, sanitizeMarkdownRawHtml(snippet), {
                  contentType: "markdown",
                })
                .run();
            } else {
              chain.insertContent(sanitizeMarkdownRawHtml(snippet), { contentType: "markdown" }).run();
            }
          }
        } else if (file.type.startsWith("image/")) {
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
            reader.onerror = () => reject(reader.error ?? new Error("FileReader error"));
            reader.readAsDataURL(file);
          });
          if (
            unmountedRef.current ||
            !editor ||
            editor.isDestroyed ||
            latestSyncPropsRef.current.readOnly ||
            !dataUrl
          ) {
            return;
          }
          if (typeof pos === "number") {
            const clampedPos = Math.min(Math.max(0, pos), editor.state.doc.content.size);
            editor
              .chain()
              .focus()
              .insertContentAt(clampedPos, {
                type: "image",
                attrs: { src: dataUrl, alt: file.name },
              })
              .run();
          } else {
            editor.chain().focus().setImage({ src: dataUrl, alt: file.name }).run();
          }
        }
      } catch (err) {
        if (!unmountedRef.current) {
          latestSyncPropsRef.current.onUploadError?.(err, file);
        }
      } finally {
        if (!unmountedRef.current) {
          setUploading(false);
        }
      }
    },
    [editor, onUploadFile],
  );

  useEffect(() => {
    fileInsertRef.current = (files, pos) => {
      if (unmountedRef.current || files.length === 0 || latestSyncPropsRef.current.readOnly) {
        return;
      }
      void (async () => {
        for (let i = 0; i < files.length; i += 1) {
          if (unmountedRef.current || latestSyncPropsRef.current.readOnly) {
            break;
          }
          const f = files[i];
          if (!f) continue;
          await handleFileInsert(f, i === 0 ? pos : undefined);
        }
      })();
    };
  }, [fileInsertRef, handleFileInsert]);

  useEffect(() => {
    const switchedDoc = lastDocIdRef.current !== docId;
    const versionChanged = lastVersionRef.current !== docVersion;
    const syncTokenChanged =
      serverSyncToken !== undefined && lastSyncedServerTokenRef.current !== serverSyncToken;
    const contentChangedExternally = incomingMarkdown !== lastSyncedServerMarkdownRef.current;

    if (!switchedDoc && !versionChanged && !syncTokenChanged && !contentChangedExternally) {
      return;
    }

    if (switchedDoc) {
      lastDocIdRef.current = docId;
      lastVersionRef.current = docVersion;
      lastSyncedServerTokenRef.current = serverSyncToken;
      markdownEmitter.cancel();
      lastEmittedMarkdownRef.current = incomingMarkdown;
      lastSyncedServerMarkdownRef.current = incomingMarkdown;
      setSourceDraft(incomingMarkdown);
      triggerMatchRef.current = null;
      clearTrigger();
      setAiSelectionRange(null);
      setLookupSelectionRange(null);
      if (editor && !editor.isDestroyed) {
        editor.commands.setContent(sanitizeMarkdownRawHtml(incomingMarkdown), {
          contentType: "markdown",
          emitUpdate: false,
        });
        // Reset plugin states (including ProseMirror history) so switching documents never
        // lets Ctrl/Cmd+Z undo back into the previously viewed document's content.
        if (editor.view) {
          editor.view.updateState(
            EditorState.create({
              doc: editor.state.doc,
              schema: editor.state.schema,
              plugins: editor.state.plugins,
            }),
          );
          editor.view.dispatch(editor.state.tr.setMeta("addToHistory", false));
        }
        lastLoadedEditorMarkdownRef.current = sanitizeSerializedMarkdown(editor.getMarkdown());
      } else {
        lastLoadedEditorMarkdownRef.current = null;
      }
      return;
    }

    if (
      hasVersionConflict ||
      isDirty ||
      latestSyncPropsRef.current.isDirty ||
      markdownEmitter.isPending()
    ) {
      return;
    }

    if (incomingMarkdown === lastEmittedMarkdownRef.current) {
      const echoAdvancedServer = incomingMarkdown !== lastSyncedServerMarkdownRef.current;
      lastVersionRef.current = docVersion;
      lastSyncedServerTokenRef.current = serverSyncToken;
      lastSyncedServerMarkdownRef.current = incomingMarkdown;
      if (echoAdvancedServer) {
        // Once the server confirms an emitted edit, advance the loaded baseline so undoing back
        // to the pre-edit text is never misclassified as an unedited initial mount.
        lastLoadedEditorMarkdownRef.current = incomingMarkdown;
      }
      return;
    }

    if (editor && !editor.isDestroyed) {
      const liveMd = sanitizeSerializedMarkdown(editor.getMarkdown());
      if (liveMd === incomingMarkdown) {
        lastVersionRef.current = docVersion;
        lastSyncedServerTokenRef.current = serverSyncToken;
        lastEmittedMarkdownRef.current = incomingMarkdown;
        lastSyncedServerMarkdownRef.current = incomingMarkdown;
        lastLoadedEditorMarkdownRef.current = liveMd;
        return;
      }
      if (
        liveMd !== lastEmittedMarkdownRef.current &&
        liveMd !== lastSyncedServerMarkdownRef.current &&
        liveMd !== lastLoadedEditorMarkdownRef.current
      ) {
        return;
      }
      lastVersionRef.current = docVersion;
      lastSyncedServerTokenRef.current = serverSyncToken;
      lastEmittedMarkdownRef.current = incomingMarkdown;
      lastSyncedServerMarkdownRef.current = incomingMarkdown;
      setSourceDraft(incomingMarkdown);
      editor.commands.setContent(sanitizeMarkdownRawHtml(incomingMarkdown), {
        contentType: "markdown",
        emitUpdate: false,
      });
      lastLoadedEditorMarkdownRef.current = sanitizeSerializedMarkdown(editor.getMarkdown());
    } else {
      lastVersionRef.current = docVersion;
      lastSyncedServerTokenRef.current = serverSyncToken;
      lastEmittedMarkdownRef.current = incomingMarkdown;
      lastSyncedServerMarkdownRef.current = incomingMarkdown;
      setSourceDraft(incomingMarkdown);
    }
  }, [
    clearTrigger,
    docId,
    docVersion,
    editor,
    hasVersionConflict,
    incomingMarkdown,
    isDirty,
    lastEmittedMarkdownRef,
    markdownEmitter,
    serverSyncToken,
    setAiSelectionRange,
    setLookupSelectionRange,
    setSourceDraft,
    triggerMatchRef,
  ]);

  const handleSourceChange = useCallback(
    (next: string): void => {
      setSourceDraft(next);
      lastEmittedMarkdownRef.current = next;
      latestSyncPropsRef.current.onChangeMarkdown?.(next);
    },
    [lastEmittedMarkdownRef, setSourceDraft],
  );

  // Flush pending debounced markdown edits on pagehide, document switch, or unmount.
  // Bind callback to the committed docId so switching from Doc A -> Doc B never flushes
  // Doc A's unsaved content into Doc B's callback.
  const committedArticleEmitRef = useRef<{
    readonly docId: string;
    readonly onChangeMarkdown: ((markdown: string) => void) | undefined;
  }>({ docId, onChangeMarkdown });

  useEffect(() => {
    if (committedArticleEmitRef.current.docId === docId) {
      committedArticleEmitRef.current = { docId, onChangeMarkdown };
    }
  }, [docId, onChangeMarkdown]);

  useEffect(() => {
    committedArticleEmitRef.current = { docId, onChangeMarkdown: onChangeMarkdownRef.current };
    const flushPendingBeforeTeardown = (): void => {
      if (
        !pendingEmitRef.current ||
        latestSyncPropsRef.current.readOnly ||
        !editor ||
        editor.isDestroyed
      ) {
        return;
      }
      markdownEmitter.cancel();
      const md = sanitizeSerializedMarkdown(editor.getMarkdown());
      if (shouldSkipUnchangedEmit(md)) {
        return;
      }
      if (md !== lastEmittedMarkdownRef.current) {
        lastEmittedMarkdownRef.current = md;
        committedArticleEmitRef.current.onChangeMarkdown?.(md);
      }
    };
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", flushPendingBeforeTeardown);
    }
    return () => {
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", flushPendingBeforeTeardown);
      }
      flushPendingBeforeTeardown();
    };
  }, [docId, editor, lastEmittedMarkdownRef, markdownEmitter, onChangeMarkdownRef, shouldSkipUnchangedEmit]);

  // Stable identity: `useArticleEditorController` keeps this object in `useCallback` deps, so a
  // fresh bundle per render rebuilt `handleSwitchMode` and re-fired mode-sync effects.
  return useMemo(
    () => ({
      uploading,
      markdownEmitter,
      flushMarkdown,
      handleFileInsert,
      handleSourceChange,
    }),
    [uploading, markdownEmitter, flushMarkdown, handleFileInsert, handleSourceChange],
  );
}

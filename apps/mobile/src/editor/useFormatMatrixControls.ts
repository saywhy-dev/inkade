import type { MobileEditorCommand } from "@inkade/core/pure";
import type React from "react";
import { useCallback, useState } from "react";
import { Keyboard } from "react-native";
import {
  closeFormatMatrixWithImeRestore,
  dismissEditorKeyboardAndMatrix,
  execFormatMatrixCommand,
  openFormatMatrixWithImeDismiss,
} from "./editor-canvas-protocol.ts";
import type { EditorCanvasWebViewHandle } from "./editor-canvas-handle.ts";

/**
 * Bear 2 style Format Matrix orchestration: the matrix is an IME-coupled overlay, so opening it
 * dismisses the keyboard and closing it restores the previous IME state.
 */
export function useFormatMatrixControls(
  canvasRef: React.RefObject<EditorCanvasWebViewHandle | null>,
) {
  const [formatMatrixOpen, setFormatMatrixOpen] = useState(false);

  const handleToggleFormatMatrix = useCallback((): void => {
    setFormatMatrixOpen((prev) => {
      if (!prev) {
        openFormatMatrixWithImeDismiss(canvasRef.current, () => Keyboard.dismiss());
        return true;
      }
      closeFormatMatrixWithImeRestore(canvasRef.current);
      return false;
    });
  }, [canvasRef]);

  const handleCloseFormatMatrix = useCallback((): void => {
    closeFormatMatrixWithImeRestore(canvasRef.current);
    setFormatMatrixOpen(false);
  }, [canvasRef]);

  const handleDismissEditorKeyboard = useCallback((): void => {
    dismissEditorKeyboardAndMatrix(canvasRef.current, () => Keyboard.dismiss());
    setFormatMatrixOpen(false);
  }, [canvasRef]);

  const handleFormatMatrixCommand = useCallback(
    (command: MobileEditorCommand, payload?: Readonly<Record<string, unknown>>): void => {
      execFormatMatrixCommand(canvasRef.current, command, payload);
    },
    [canvasRef],
  );

  return {
    formatMatrixOpen,
    handleToggleFormatMatrix,
    handleCloseFormatMatrix,
    handleDismissEditorKeyboard,
    handleFormatMatrixCommand,
  };
}

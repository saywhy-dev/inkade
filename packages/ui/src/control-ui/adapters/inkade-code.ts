"use client";

import {
  Code as CuCode,
  CodeActions as CuCodeActions,
  CodeContent as CuCodeContent,
  CodeCopy as CuCodeCopy,
  CodeEditable as CuCodeEditable,
  CodeFloatingCopy as CuCodeFloatingCopy,
  CodeHeader as CuCodeHeader,
  CodeTitle as CuCodeTitle,
} from "@ctrl-ui/react/ui/code";
import type React from "react";

export type {
  CodeProps,
  CodeContentProps,
  CodeHeaderProps,
  CodeTokenLine,
} from "@ctrl-ui/react/ui/code";

export const Code: typeof CuCode = CuCode;
export const CodeHeader: typeof CuCodeHeader = CuCodeHeader;
export const CodeTitle: typeof CuCodeTitle = CuCodeTitle;
export const CodeActions: typeof CuCodeActions = CuCodeActions;
export const CodeContent: typeof CuCodeContent = CuCodeContent;
export const CodeCopy: typeof CuCodeCopy = CuCodeCopy;
export const CodeFloatingCopy: typeof CuCodeFloatingCopy = CuCodeFloatingCopy;
export const CodeEditable: typeof CuCodeEditable = CuCodeEditable;
export type { React };

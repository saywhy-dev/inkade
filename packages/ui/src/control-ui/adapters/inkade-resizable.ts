"use client";

import {
  ResizableFloatingPanel as CuResizableFloatingPanel,
  ResizableHandle as CuResizableHandle,
  ResizablePanel as CuResizablePanel,
  ResizablePanelGroup as CuResizablePanelGroup,
} from "@ctrl-ui/react/ui/resizable";
import type React from "react";

export type {
  ResizableFloatingPanelProps,
  ResizableHandleProps,
  ResizableLayout,
  ResizablePanelGroupProps,
  ResizablePanelHandle,
  ResizablePanelProps,
  ResizablePanelSize,
} from "@ctrl-ui/react/ui/resizable";

/** App split-pane surface backed by Control UI (react-resizable-panels). */
export const ResizablePanelGroup: typeof CuResizablePanelGroup = CuResizablePanelGroup;
export const ResizablePanel: typeof CuResizablePanel = CuResizablePanel;
export const ResizableHandle: typeof CuResizableHandle = CuResizableHandle;
export const ResizableFloatingPanel: typeof CuResizableFloatingPanel =
  CuResizableFloatingPanel;
export type { React };

"use client";

import {
  ToolApproval as CuToolApproval,
  ToolApprovalApprove as CuToolApprovalApprove,
  ToolApprovalBody as CuToolApprovalBody,
  ToolApprovalDeny as CuToolApprovalDeny,
  ToolApprovalDescription as CuToolApprovalDescription,
  ToolApprovalField as CuToolApprovalField,
  ToolApprovalFooter as CuToolApprovalFooter,
  ToolApprovalHeader as CuToolApprovalHeader,
  ToolApprovalIcon as CuToolApprovalIcon,
  ToolApprovalPreview as CuToolApprovalPreview,
  ToolApprovalRisk as CuToolApprovalRisk,
  ToolApprovalStatus as CuToolApprovalStatus,
  ToolApprovalTitle as CuToolApprovalTitle,
} from "@ctrl-ui/react/tool-approval";
import type React from "react";

export type {
  ToolApprovalProps,
  ToolApprovalRiskLevel,
  ToolApprovalState,
} from "@ctrl-ui/react/tool-approval";

export const ToolApproval: typeof CuToolApproval = CuToolApproval;
export const ToolApprovalBody: typeof CuToolApprovalBody = CuToolApprovalBody;
export const ToolApprovalHeader: typeof CuToolApprovalHeader = CuToolApprovalHeader;
export const ToolApprovalIcon: typeof CuToolApprovalIcon = CuToolApprovalIcon;
export const ToolApprovalTitle: typeof CuToolApprovalTitle = CuToolApprovalTitle;
export const ToolApprovalRisk: typeof CuToolApprovalRisk = CuToolApprovalRisk;
export const ToolApprovalStatus: typeof CuToolApprovalStatus = CuToolApprovalStatus;
export const ToolApprovalDescription: typeof CuToolApprovalDescription =
  CuToolApprovalDescription;
export const ToolApprovalPreview: typeof CuToolApprovalPreview = CuToolApprovalPreview;
export const ToolApprovalField: typeof CuToolApprovalField = CuToolApprovalField;
export const ToolApprovalFooter: typeof CuToolApprovalFooter = CuToolApprovalFooter;
export const ToolApprovalApprove: typeof CuToolApprovalApprove = CuToolApprovalApprove;
export const ToolApprovalDeny: typeof CuToolApprovalDeny = CuToolApprovalDeny;
export type { React };

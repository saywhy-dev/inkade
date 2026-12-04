"use client";

import {
  Activity as CuActivity,
  ActivityContent as CuActivityContent,
  ActivityIcon as CuActivityIcon,
  ActivityRow as CuActivityRow,
  ActivityStatus as CuActivityStatus,
  ActivityTitle as CuActivityTitle,
  ActivityTrigger as CuActivityTrigger,
} from "@ctrl-ui/react/activity";
import type React from "react";

export type {
  ActivityDetailFormat,
  ActivityKind,
  ActivityProps,
  ActivityState,
} from "@ctrl-ui/react/activity";

export const Activity: typeof CuActivity = CuActivity;
export const ActivityRow: typeof CuActivityRow = CuActivityRow;
export const ActivityTrigger: typeof CuActivityTrigger = CuActivityTrigger;
export const ActivityIcon: typeof CuActivityIcon = CuActivityIcon;
export const ActivityTitle: typeof CuActivityTitle = CuActivityTitle;
export const ActivityStatus: typeof CuActivityStatus = CuActivityStatus;
export const ActivityContent: typeof CuActivityContent = CuActivityContent;
export type { React };

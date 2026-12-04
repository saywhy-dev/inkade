"use client";

import {
  Timeline as CuTimeline,
  TimelineContent as CuTimelineContent,
  TimelineDescription as CuTimelineDescription,
  TimelineIndicator as CuTimelineIndicator,
  TimelineItem as CuTimelineItem,
  TimelineMeta as CuTimelineMeta,
  TimelineSeparator as CuTimelineSeparator,
  TimelineTitle as CuTimelineTitle,
} from "@ctrl-ui/react/ui/timeline";
import type React from "react";

export type {
  TimelineContentProps,
  TimelineDescriptionProps,
  TimelineIndicatorProps,
  TimelineItemProps,
  TimelineMetaProps,
  TimelineProps,
  TimelineSeparatorProps,
  TimelineState,
  TimelineTitleProps,
} from "@ctrl-ui/react/ui/timeline";

export const Timeline: typeof CuTimeline = CuTimeline;
export const TimelineItem: typeof CuTimelineItem = CuTimelineItem;
export const TimelineIndicator: typeof CuTimelineIndicator = CuTimelineIndicator;
export const TimelineSeparator: typeof CuTimelineSeparator = CuTimelineSeparator;
export const TimelineContent: typeof CuTimelineContent = CuTimelineContent;
export const TimelineTitle: typeof CuTimelineTitle = CuTimelineTitle;
export const TimelineDescription: typeof CuTimelineDescription = CuTimelineDescription;
export const TimelineMeta: typeof CuTimelineMeta = CuTimelineMeta;
export type { React };

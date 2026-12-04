import type { StorageBucketsResponse } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useMemo } from "react";
import type { BucketMeterSegment } from "./BucketMeter.tsx";

type TranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

export function buildStorageBucketSegments(
  data: StorageBucketsResponse | null | undefined,
  t: TranslateFn,
  fallbackSegments: readonly BucketMeterSegment[] = [],
): readonly BucketMeterSegment[] {
  if (!data) {
    return fallbackSegments;
  }
  const byKey = new Map(data.buckets.map((bucket) => [bucket.key, bucket]));
  return [
    {
      id: "articles",
      label: t("settings.bucketArticles"),
      value: byKey.get("articles")?.bytes ?? 0,
      tone: "primary",
    },
    {
      id: "outlines",
      label: t("settings.bucketOutlines"),
      value: byKey.get("outlines")?.bytes ?? 0,
      tone: "info",
    },
    {
      id: "clips",
      label: t("settings.bucketClips"),
      value: byKey.get("clips")?.bytes ?? 0,
      tone: "teal",
    },
    {
      id: "attachments",
      label: t("settings.bucketAttachments"),
      value: byKey.get("attachments")?.bytes ?? 0,
      tone: "warning",
    },
  ];
}

export function useStorageBucketSegments(
  data: StorageBucketsResponse | null | undefined,
  fallbackSegments?: readonly BucketMeterSegment[],
): readonly BucketMeterSegment[] {
  const { t } = useInkadeTranslation();
  return useMemo(
    () => buildStorageBucketSegments(data, t, fallbackSegments),
    [data, fallbackSegments, t],
  );
}

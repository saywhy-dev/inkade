import { asSpaceId, type SpaceId } from "@inkade/core";
import * as Clipboard from "expo-clipboard";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  parseCaptureIncomingParams,
  type CaptureIncomingParams,
  type CaptureMorphMode,
  type CaptureTarget,
} from "../lib/capture-intent.ts";
import { isStrictHttpUrl } from "../lib/url.ts";

export interface CaptureFormState {
  readonly mode: CaptureMorphMode;
  readonly target: CaptureTarget;
  readonly content: string;
  readonly url: string;
  readonly title: string;
  readonly tagsRaw: string;
}

export interface CaptureInput {
  readonly form: CaptureFormState;
  readonly selectedSpaceId: SpaceId | undefined;
}

export function useCaptureFormState(params: CaptureIncomingParams, initial: CaptureInput | null) {
  const paramsKey = `${params.target ?? ""}\0${params.url ?? ""}\0${params.text ?? ""}\0${params.title ?? ""}\0${params.spaceId ?? ""}`;
  const parsedIncoming = useMemo(
    () => parseCaptureIncomingParams(params),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paramsKey],
  );

  const [form, setForm] = useState<CaptureFormState>(() => initial?.form ?? {
    mode: "note",
    target: parsedIncoming.target,
    content: parsedIncoming.content,
    url: parsedIncoming.url,
    title: parsedIncoming.title,
    tagsRaw: "",
  });
  const [clipboardUrl, setClipboardUrl] = useState<string | null>(parsedIncoming.detectedUrl);
  const [selectedSpaceId, setSelectedSpaceId] = useState<SpaceId | undefined>(() =>
    initial?.selectedSpaceId ?? (parsedIncoming.spaceId ? asSpaceId(parsedIncoming.spaceId) : undefined),
  );
  const lastParamsKeyRef = useRef(paramsKey);

  useEffect(() => {
    if (lastParamsKeyRef.current === paramsKey) return;
    lastParamsKeyRef.current = paramsKey;
    setForm((prev) => ({
      ...prev,
      mode: "note",
      target: parsedIncoming.target,
      content: parsedIncoming.content,
      url: parsedIncoming.url,
      title: parsedIncoming.title,
    }));
    if (parsedIncoming.detectedUrl) setClipboardUrl(parsedIncoming.detectedUrl);
    if (parsedIncoming.spaceId) setSelectedSpaceId(asSpaceId(parsedIncoming.spaceId));
  }, [paramsKey, parsedIncoming]);

  useEffect(() => {
    if (parsedIncoming.detectedUrl) return;
    let active = true;
    void Clipboard.getStringAsync()
      .then((raw) => {
        if (!active) return;
        const clean = raw.trim();
        if (isStrictHttpUrl(clean)) setClipboardUrl(clean);
      })
      .catch(() => {
        /* clipboard access is optional on capture startup */
      });
    return () => {
      active = false;
    };
  }, [parsedIncoming.detectedUrl]);

  return useMemo(
    () => ({ parsedIncoming, form, setForm, clipboardUrl, selectedSpaceId, setSelectedSpaceId }),
    [clipboardUrl, form, parsedIncoming, selectedSpaceId],
  );
}

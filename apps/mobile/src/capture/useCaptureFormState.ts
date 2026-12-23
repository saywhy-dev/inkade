import { asSpaceId, ignoreExpectedError, MOBILE_CAPTURE_MORPH_MODES, type SpaceId } from "@inkade/core";
import * as Clipboard from "expo-clipboard";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  parseCaptureIncomingParams,
  type CaptureIncomingParams,
  type CaptureMorphMode,
  type CaptureTarget,
} from "../lib/capture-intent.ts";
import {
  readStagedShareIntentForHandle,
  type ReadStagedShareResult,
  type StagedShareAttachment,
} from "../lib/staged-share-intent.ts";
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
  let shareHandle = "";
  if (typeof params.shareHandle === "string") {
    shareHandle = params.shareHandle.trim();
  }
  const hasShareHandle = shareHandle.length > 0;
  const paramsKey = `${params.target ?? ""}\0${params.url ?? ""}\0${params.text ?? ""}\0${params.title ?? ""}\0${params.spaceId ?? ""}\0${shareHandle}`;
  const parsedIncoming = useMemo(
    () => parseCaptureIncomingParams(params),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paramsKey],
  );

  const [form, setForm] = useState<CaptureFormState>(() => initial?.form ?? {
    mode: MOBILE_CAPTURE_MORPH_MODES.byKey.Note,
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
  const [stagedShareStatus, setStagedShareStatus] = useState<
    ReadStagedShareResult["status"] | "idle" | "loading"
  >(() => (hasShareHandle ? "loading" : "idle"));
  const [stagedShareAttachment, setStagedShareAttachment] = useState<StagedShareAttachment | null>(
    null,
  );
  const stagedShareAttachmentName = stagedShareAttachment?.name ?? null;
  const lastParamsKeyRef = useRef(paramsKey);

  useEffect(() => {
    if (lastParamsKeyRef.current === paramsKey) return;
    lastParamsKeyRef.current = paramsKey;
    setForm((prev) => ({
      ...prev,
      mode: MOBILE_CAPTURE_MORPH_MODES.byKey.Note,
      target: parsedIncoming.target,
      content: parsedIncoming.content,
      url: parsedIncoming.url,
      title: parsedIncoming.title,
    }));
    if (parsedIncoming.detectedUrl) setClipboardUrl(parsedIncoming.detectedUrl);
    if (parsedIncoming.spaceId) setSelectedSpaceId(asSpaceId(parsedIncoming.spaceId));
  }, [paramsKey, parsedIncoming]);

  useEffect(() => {
    if (!hasShareHandle) {
      setStagedShareStatus("idle");
      setStagedShareAttachment(null);
      return;
    }
    let active = true;
    setStagedShareStatus("loading");
    void readStagedShareIntentForHandle(shareHandle)
      .then((res) => {
        if (!active) return;
        setStagedShareStatus(res.status);
        if (res.status !== "ready") {
          setStagedShareAttachment(null);
          return;
        }
        setStagedShareAttachment(res.payload.attachment ?? null);
        const hydrated = parseCaptureIncomingParams({
          target: params.target,
          text: res.payload.text.length > 0 ? res.payload.text : undefined,
          url: res.payload.url.length > 0 ? res.payload.url : undefined,
          title: res.payload.title.length > 0 ? res.payload.title : undefined,
          spaceId: params.spaceId,
        });
        setForm((prev) => ({
          ...prev,
          mode: MOBILE_CAPTURE_MORPH_MODES.byKey.Note,
          target: hydrated.target,
          content: hydrated.content,
          url: hydrated.url,
          title: hydrated.title,
        }));
        if (hydrated.detectedUrl) setClipboardUrl(hydrated.detectedUrl);
      })
      .catch((err) => {
        ignoreExpectedError(err, "storage_unavailable");
        if (active) setStagedShareStatus("invalid");
      });
    return () => {
      active = false;
    };
  }, [hasShareHandle, params.spaceId, params.target, shareHandle]);

  useEffect(() => {
    if (parsedIncoming.detectedUrl || hasShareHandle) return;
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
  }, [hasShareHandle, parsedIncoming.detectedUrl]);

  return useMemo(
    () => ({
      parsedIncoming,
      form,
      setForm,
      clipboardUrl,
      selectedSpaceId,
      setSelectedSpaceId,
      stagedShareStatus,
      stagedShareAttachment,
      setStagedShareAttachment,
      stagedShareAttachmentName,
    }),
    [
      clipboardUrl,
      form,
      parsedIncoming,
      selectedSpaceId,
      stagedShareAttachment,
      stagedShareAttachmentName,
      stagedShareStatus,
    ],
  );
}

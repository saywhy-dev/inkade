import {
  asSpaceId,
  parseTagListInput,
  type IngestClipUrlInput,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useInkadeMutation,
  useInkadeSpaces,
  useLocalFirstCreateDocument,
  useLocalFirstDailyAppend,
} from "@inkade/sdk/react";
import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useInkadeClient } from "../api/client.ts";
import {
  parseCaptureIncomingParams,
  type CaptureIncomingParams,
  type CaptureTarget,
} from "../lib/capture-intent.ts";
import { formatErrorMessage } from "../lib/errors.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../lib/haptics.ts";
import { isStrictHttpUrl } from "../lib/url.ts";
import { resolveDefaultCaptureSpaceId, selectActiveSpaces } from "../lib/view-models.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  dismissCaptureScreen,
  executeClipCapture,
  executeDailyCapture,
  executeInboxCapture,
} from "./capture-submit-executors.ts";

export interface CaptureFormState {
  readonly target: CaptureTarget;
  readonly content: string;
  readonly url: string;
  readonly title: string;
  readonly tagsRaw: string;
}

function useCaptureFormState(params: CaptureIncomingParams) {
  const paramsKey = `${params.target ?? ""}\0${params.url ?? ""}\0${params.text ?? ""}\0${params.title ?? ""}\0${params.spaceId ?? ""}`;
  const parsedIncoming = useMemo(
    () => parseCaptureIncomingParams(params),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paramsKey],
  );

  const [form, setForm] = useState<CaptureFormState>(() => ({
    target: parsedIncoming.target,
    content: parsedIncoming.content,
    url: parsedIncoming.url,
    title: parsedIncoming.title,
    tagsRaw: "",
  }));
  const [clipboardUrl, setClipboardUrl] = useState<string | null>(parsedIncoming.detectedUrl);
  const [selectedSpaceId, setSelectedSpaceId] = useState<SpaceId | undefined>(() =>
    parsedIncoming.spaceId ? asSpaceId(parsedIncoming.spaceId) : undefined,
  );
  const lastParamsKeyRef = useRef(paramsKey);

  useEffect(() => {
    if (lastParamsKeyRef.current === paramsKey) return;
    lastParamsKeyRef.current = paramsKey;
    setForm((prev) => ({
      ...prev,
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

function useCaptureMutations() {
  const createDoc = useLocalFirstCreateDocument();
  const dailyAppend = useLocalFirstDailyAppend();
  const ingestClip = useInkadeMutation({
    mutationFn: (sdkClient, input: IngestClipUrlInput) => sdkClient.clips.ingestUrl(input),
    onSuccessInvalidate: ({ data, queryClient }) =>
      inkadeInvalidations.documentChanged(queryClient, {
        documentId: data.document.id,
        kind: data.document.kind,
      }),
  });
  return useMemo(
    () => ({ createDoc, dailyAppend, ingestClip }),
    [createDoc, dailyAppend, ingestClip],
  );
}

async function runCaptureSubmit(params: {
  readonly form: CaptureFormState;
  readonly cleanContent: string;
  readonly tags: readonly string[];
  readonly defaultSpaceId: SpaceId | undefined;
  readonly client: ReturnType<typeof useInkadeClient>;
  readonly isOnline: boolean;
  readonly hapticsEnabled: boolean;
  readonly showToast: ReturnType<typeof useAppStore.getState>["showToast"];
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly mutations: ReturnType<typeof useCaptureMutations>;
}): Promise<boolean> {
  const { form, cleanContent, tags, defaultSpaceId, client, isOnline, hapticsEnabled, showToast, t, mutations } = params;
  if (form.target === "clip") {
    return executeClipCapture({
      cleanUrl: form.url.trim(),
      rawTitle: form.title,
      tags,
      spaceId: defaultSpaceId,
      client,
      isOnline,
      hapticsEnabled,
      showToast,
      t,
      ingestUrl: (input) => mutations.ingestClip.mutateAsync(input),
    });
  }
  if (form.target === "daily") {
    await executeDailyCapture({
      cleanContent,
      tags,
      isOnline,
      showToast,
      t,
      dailyAppend: (vars) => mutations.dailyAppend.mutateAsync(vars),
    });
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    return true;
  }
  const ok = await executeInboxCapture({
    cleanContent,
    cleanUrl: form.url.trim(),
    rawTitle: form.title,
    tags,
    defaultSpaceId,
    client,
    isOnline,
    showToast,
    t,
    createDocument: (vars) => mutations.createDoc.mutateAsync(vars),
  });
  if (ok) void triggerOutcomeHaptic(hapticsEnabled, "success");
  return ok;
}

export function useCaptureSubmission(params: CaptureIncomingParams) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const connection = useAppStore((s) => s.connection);
  const isOnline = useAppStore((s) => s.isOnline);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const formState = useCaptureFormState(params);
  const [submitting, setSubmitting] = useState(false);
  const mutations = useCaptureMutations();

  const whoami = connection.status === "connected" ? connection.whoami : null;
  const spacesQuery = useInkadeSpaces({
    includeArchived: false,
    enabled: connection.status === "connected",
  });
  const visibleSpaces = useMemo(
    () => selectActiveSpaces(spacesQuery.data ?? whoami?.visibleSpaces ?? []),
    [spacesQuery.data, whoami?.visibleSpaces],
  );
  const defaultSpaceId = useMemo(
    () => resolveDefaultCaptureSpaceId(formState.selectedSpaceId, visibleSpaces),
    [formState.selectedSpaceId, visibleSpaces],
  );

  const setField = useCallback(
    <K extends keyof CaptureFormState>(field: K, value: CaptureFormState[K]) => {
      formState.setForm((prev) => ({ ...prev, [field]: value }));
    },
    [formState],
  );
  const selectTarget = useCallback(
    (nextTarget: CaptureTarget) => {
      void triggerSelectionHaptic(hapticsEnabled);
      setField("target", nextTarget);
    },
    [hapticsEnabled, setField],
  );
  const applyClipboardUrl = useCallback(() => {
    if (!formState.clipboardUrl) return;
    formState.setForm((prev) => ({ ...prev, target: "clip", url: formState.clipboardUrl ?? "" }));
  }, [formState]);

  const handleSubmit = useCallback(async () => {
    if (submitting || connection.status !== "connected") return;
    const cleanContent = formState.form.content.trim();
    if (formState.form.target !== "clip" && !cleanContent) {
      showToast({ message: t("mobile.capture.emptyError"), tone: "warning" });
      return;
    }

    setSubmitting(true);
    try {
      const done = await runCaptureSubmit({
        form: formState.form,
        cleanContent,
        tags: parseTagListInput(formState.form.tagsRaw),
        defaultSpaceId,
        client,
        isOnline,
        hapticsEnabled,
        showToast,
        t,
        mutations,
      });
      if (done) dismissCaptureScreen();
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    } finally {
      setSubmitting(false);
    }
  }, [client, connection.status, defaultSpaceId, formState.form, hapticsEnabled, isOnline, mutations, showToast, submitting, t]);

  return useMemo(
    () => ({
      form: formState.form,
      setField,
      selectTarget,
      clipboardUrl: formState.clipboardUrl,
      applyClipboardUrl,
      visibleSpaces,
      defaultSpaceId,
      setSelectedSpaceId: formState.setSelectedSpaceId,
      submitting,
      hasIncomingUrl: Boolean(formState.parsedIncoming.url),
      hasIncomingText: Boolean(formState.parsedIncoming.content),
      handleSubmit,
    }),
    [
      applyClipboardUrl,
      defaultSpaceId,
      formState.clipboardUrl,
      formState.form,
      formState.parsedIncoming.content,
      formState.parsedIncoming.url,
      formState.setSelectedSpaceId,
      handleSubmit,
      selectTarget,
      setField,
      submitting,
      visibleSpaces,
    ],
  );
}

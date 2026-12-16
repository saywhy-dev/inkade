import { useInkadeTranslation } from "@inkade/i18n";
import { Field, Separator, Textarea } from "@inkade/ui/primitives";
import React from "react";
import { SpaceSelectField } from "../shared/SpaceSelectField.tsx";
import { usePopupStore } from "../stores/popup-store.ts";

/**
 * The 1-second clip path: a title, the target Space, and nothing else.
 * Every other control lives behind {@link PopupDetailsDisclosure}.
 */
export function PopupClipCoreFields({
  onMarkEdited,
}: {
  readonly onMarkEdited: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { title, spaceId, spaces, setField } = usePopupStore();

  return (
    <>
      <Textarea
        aria-label={t("clipper.titleLabel")}
        className="max-h-14 min-h-0 overflow-y-auto px-0 py-0.5 text-[14.5px] font-semibold leading-snug tracking-tight"
        id="clip-title"
        onChange={(e) => {
          onMarkEdited();
          setField("title", e.target.value.replace(/\r?\n/g, " "));
        }}
        placeholder={t("clipper.titlePlaceholder")}
        rows={1}
        unstyled
        value={title}
      />

      <Separator />

      <Field className="w-full min-w-0">
        <SpaceSelectField
          id="clip-space"
          label={t("clipper.spaceLabel")}
          onChange={(nextSpaceId) => {
            onMarkEdited();
            setField("spaceId", nextSpaceId);
          }}
          spaces={spaces}
          value={spaceId}
        />
      </Field>
    </>
  );
}

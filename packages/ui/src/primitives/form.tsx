"use client";

import { t } from "@inkade/i18n";
import React, { createContext, useContext, useId } from "react";
import {
  Controller,
  type ControllerProps,
  type FieldError as RhfFieldError,
  type FieldPath,
  type FieldValues,
  FormProvider,
  useFormContext,
  useFormState,
} from "react-hook-form";
import { cn } from "../lib/utils.ts";

export const Form = FormProvider;

interface FormFieldContextValue<
  TFieldValues extends FieldValues = FieldValues,
  TName extends FieldPath<TFieldValues> = FieldPath<TFieldValues>,
> {
  readonly name: TName;
}

const FormFieldContext = createContext<FormFieldContextValue | null>(null);

interface FormItemContextValue {
  readonly id: string;
}

const FormItemContext = createContext<FormItemContextValue | null>(null);

export function FormField<
  TFieldValues extends FieldValues = FieldValues,
  TName extends FieldPath<TFieldValues> = FieldPath<TFieldValues>,
>({ ...props }: ControllerProps<TFieldValues, TName>): React.ReactElement {
  return (
    <FormFieldContext.Provider value={{ name: props.name }}>
      <Controller {...props} />
    </FormFieldContext.Provider>
  );
}

export function useFormField(): {
  readonly id: string;
  readonly name: string;
  readonly formItemId: string;
  readonly formDescriptionId: string;
  readonly formMessageId: string;
  readonly invalid: boolean;
  readonly isDirty: boolean;
  readonly isTouched: boolean;
  readonly isValidating: boolean;
  readonly error?: RhfFieldError | undefined;
} {
  const fieldContext = useContext(FormFieldContext);
  const itemContext = useContext(FormItemContext);
  const { getFieldState } = useFormContext();
  const formState = useFormState(fieldContext ? { name: fieldContext.name } : {});

  if (!fieldContext) {
    throw new Error("useFormField must be used within <FormField>");
  }

  const fieldState = getFieldState(fieldContext.name, formState);
  const id = itemContext?.id ?? fieldContext.name;

  return {
    id,
    name: fieldContext.name,
    formItemId: `${id}-form-item`,
    formDescriptionId: `${id}-form-item-description`,
    formMessageId: `${id}-form-item-message`,
    ...fieldState,
  };
}

export function FormItem({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.ReactElement {
  const id = useId();
  return (
    <FormItemContext.Provider value={{ id }}>
      <div
        className={cn("flex flex-col gap-1.5", className)}
        data-slot="form-item"
        {...props}
      />
    </FormItemContext.Provider>
  );
}

export function FormLabel({
  className,
  ...props
}: React.LabelHTMLAttributes<HTMLLabelElement>): React.ReactElement {
  const { error, formItemId } = useFormField();
  return (
    <label
      className={cn(
        "inline-flex items-center gap-2 font-medium text-sm/5 text-foreground data-[error=true]:text-destructive-text",
        className,
      )}
      data-error={Boolean(error)}
      data-slot="form-label"
      htmlFor={formItemId}
      {...props}
    />
  );
}

export function FormControl({
  children,
}: {
  readonly children: React.ReactElement<Record<string, unknown>>;
}): React.ReactElement {
  const { error, formItemId, formDescriptionId, formMessageId } = useFormField();
  const existingDescribedBy =
    typeof children.props["aria-describedby"] === "string"
      ? children.props["aria-describedby"]
      : undefined;
  const describedBy = error
    ? [existingDescribedBy, formDescriptionId, formMessageId].filter(Boolean).join(" ")
    : [existingDescribedBy, formDescriptionId].filter(Boolean).join(" ") || undefined;

  return React.cloneElement(children, {
    id: children.props["id"] ?? formItemId,
    "aria-invalid": Boolean(error),
    ...(describedBy ? { "aria-describedby": describedBy } : {}),
  });
}

export function FormDescription({
  className,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>): React.ReactElement {
  const { formDescriptionId } = useFormField();
  return (
    <p
      className={cn("text-xs text-muted-foreground", className)}
      data-slot="form-description"
      id={formDescriptionId}
      {...props}
    />
  );
}

const MAX_FORM_MESSAGE_CHARS = 200;

const UNSAFE_FORM_ERROR_PATTERNS: readonly RegExp[] = [
  /\bSQLITE_[A-Z0-9_]+\b/i,
  /\bconstraint\s+failed\b/i,
  /\b(?:SELECT|DELETE)\b[^\r\n;]*\bFROM\b/i,
  /\bINSERT\s+INTO\b/i,
  /\bUPDATE\b[^\r\n;]*\bSET\b/i,
  /\/(?:Users|home|var|tmp|opt)\/\S+/i,
  /[A-Za-z]:\\\S+/,
  /(?:^|\n)\s*at\s+[^\r\n]+:\d+:\d+/m,
  /Bearer\s+[A-Za-z0-9._~+/=-]+/i,
  /\bink_(?:emb_)?[A-Za-z0-9_-]{6,}\b/,
  /(?:authorization|cookie|set-cookie|x-api-key)\s*[:=]/i,
  /[?&](?:token|access_token|embedTicket|ticket|secret|password|key|cookie)=/i,
  /\bHTTP\s+5\d\d\b|\b50[0234]\b|internal server error|bad gateway|service unavailable/i,
  /^(?:Type|Reference|Syntax|Range|URI|Eval)?Error\s*:/i,
  /^[A-Z][A-Z0-9_]{3,}$/,
  /\b[A-Z]{2,}(?:_[A-Z0-9]+){2,}\b/,
];

function resolveSafeFormMessage(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.length > MAX_FORM_MESSAGE_CHARS) {
    return String(t("errors.validationError"));
  }
  for (const pattern of UNSAFE_FORM_ERROR_PATTERNS) {
    if (pattern.test(trimmed)) {
      return String(t("errors.validationError"));
    }
  }
  return trimmed;
}

export function FormMessage({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>): React.ReactElement | null {
  const { error, formMessageId } = useFormField();
  const body = error ? resolveSafeFormMessage(String(error.message ?? "")) : children;
  if (!body) return null;
  return (
    <p
      className={cn("text-xs font-medium text-destructive-text", className)}
      data-slot="form-message"
      id={formMessageId}
      role="alert"
      {...props}
    >
      {body}
    </p>
  );
}

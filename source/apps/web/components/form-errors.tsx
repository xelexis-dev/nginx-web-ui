"use client";
import type { MouseEvent } from "react";
import { Banner } from "@repo/ui";
import { focusFormError, formErrorControl } from "@/lib/use-form-error-focus";
import styles from "./form-errors.module.css";

export function focusFormErrorLink(
  event: MouseEvent<HTMLElement>,
  name: string,
  id?: string,
) {
  event.preventDefault();
  const form = event.currentTarget.closest("form");
  const field = form && formErrorControl(form, name, id);
  if (field) focusFormError(field);
}

/** The form's own message, unless a field is named as wrong: then the list and the field say it. */
export function formError(state: {
  error?: string;
  fieldErrors?: Record<string, string>;
}) {
  return Object.values(state.fieldErrors ?? {}).some(Boolean)
    ? undefined
    : state.error;
}

/** The API names wrong fields alphabetically; this puts them in the order of the form's own ids. */
export function orderedErrors(
  errors: Record<string, string> | undefined,
  ids: Record<string, string>,
) {
  const names = Object.keys(ids);
  const place = (name: string) => {
    const index = names.indexOf(name);
    return index < 0 ? names.length : index;
  };
  return Object.entries(errors ?? {})
    .filter(([, message]) => message)
    .sort(([a], [b]) => place(a) - place(b));
}

export function FormErrors({
  errors,
  targets = {},
}: {
  errors?: Record<string, string>;
  /** Field name → control id, in the order of the screen. */
  targets?: Record<string, string>;
}) {
  const entries = orderedErrors(errors, targets);
  if (!entries.length) return null;
  return (
    <Banner
      tone="error"
      role="alert"
      title={
        <span className={styles.errorLinks} data-form-error-summary>
          {entries.map(([key, message]) => (
            <button
              type="button"
              className={styles.errorLink}
              key={key}
              onClick={(event) => focusFormErrorLink(event, key, targets[key])}
            >
              {message}
            </button>
          ))}
        </span>
      }
    />
  );
}

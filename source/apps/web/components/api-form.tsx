"use client";

import { useFormErrorFocus } from "@/lib/use-form-error-focus";
import { createContext, useActionState, useCallback, useContext, useEffect, useMemo, useState, type ComponentProps, type ReactNode } from "react";
import { Banner, Button, Icon, NamedIconButton, type ButtonProps, type IconName } from "@repo/ui";
import type { ActionRef } from "@repo/contracts";
import { useApiAction } from "@/lib/use-api-action";
import styles from "./api-form.module.css";

interface FormState {
  ok: boolean;
  error?: string;
}
const INITIAL: FormState = { ok: false };

/** Whether the form around the button waits for its answer. */
const FormPending = createContext(false);
/** The forms of a group that wait for their answer, by id: for a button that stands outside its form. */
const GroupPending = createContext<{ ids: ReadonlySet<string>; report: (id: string, pending: boolean) => void } | null>(null);

/** Around ApiForms whose submit button stands elsewhere (`form={id}`), so that button shows the wait too. */
export function ApiFormGroup({ children }: { children: ReactNode }) {
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set());
  const report = useCallback((id: string, pending: boolean) => setIds((current) => {
    if (current.has(id) === pending) return current;
    const next = new Set(current);
    if (pending) next.add(id);
    else next.delete(id);
    return next;
  }), []);
  const group = useMemo(() => ({ ids, report }), [ids, report]);
  return <GroupPending.Provider value={group}>{children}</GroupPending.Provider>;
}

function useSubmitState(form?: string, lockedBy?: string) {
  const own = useContext(FormPending);
  const ids = useContext(GroupPending)?.ids;
  const waits = (id: string) => ids?.has(id) ?? false;
  return {
    pending: form ? waits(form) : own,
    locked: lockedBy !== undefined && waits(lockedBy),
  };
}

/**
 * The submit button of an ApiForm: spinner and 「…중」 from the press to the answer, and no second press.
 * `lockedBy` is the id of another form of the group that decides the same thing: while that one waits for its
 * answer, this button is only locked and keeps its own text.
 */
export function ApiFormButton({
  lockedBy,
  disabled,
  ...props
}: Omit<ButtonProps, "type" | "pending"> & { pendingLabel: ReactNode; lockedBy?: string }) {
  const { pending, locked } = useSubmitState(props.form, lockedBy);
  return (
    <Button
      {...props}
      type="submit"
      pending={pending}
      disabled={disabled || locked}
    />
  );
}

export function ApiFormIconButton({
  form,
  lockedBy,
  disabled,
  icon,
  label,
  pendingLabel,
  shownName,
  size,
  variant,
}: {
  form?: string;
  lockedBy?: string;
  disabled?: boolean;
  icon: IconName;
  label: string;
  pendingLabel: string;
  shownName: string;
  size: ButtonProps["size"];
  variant: ButtonProps["variant"];
}) {
  const { pending, locked } = useSubmitState(form, lockedBy);
  return (
    <NamedIconButton
      type="submit"
      form={form}
      size={size}
      variant={variant}
      label={pending ? pendingLabel : label}
      shownName={shownName}
      aria-busy={pending || undefined}
      disabled={disabled || pending || locked}
    >
      <Icon name={pending ? "loaderCircle" : icon} />
    </NamedIconButton>
  );
}

/** Uses the existing form layout while submitting directly to the browser-session API. */
export function ApiForm({
  action,
  children,
  onSubmit,
  focusErrors = false,
  ...props
}: Omit<ComponentProps<"form">, "action"> & { action: ActionRef; focusErrors?: boolean }) {
  const [state, submit, pending] = useActionState(
    useApiAction<FormState>(action),
    INITIAL,
  );
  const { id } = props;
  const report = useContext(GroupPending)?.report;
  useEffect(() => {
    if (!id || !report) return;
    report(id, pending);
    return () => report(id, false);
  }, [id, report, pending]);
  const focusError = useFormErrorFocus(state, {
    failed: focusErrors && Boolean(state.error),
    target: (form) => form.querySelector<HTMLElement>('[data-api-form-error] > [role="alert"]'),
  });
  return (
    <form
      {...props}
      action={submit}
      aria-busy={pending}
      onSubmit={(event) => {
        if (pending) event.preventDefault();
        else {
          onSubmit?.(event);
          focusError(event);
        }
      }}
    >
      <FormPending.Provider value={pending}>{children}</FormPending.Provider>
      {state.error ? (
        <div className={styles.error} data-api-form-error>
          <Banner tone="error" role="alert" title={state.error} />
        </div>
      ) : null}
    </form>
  );
}

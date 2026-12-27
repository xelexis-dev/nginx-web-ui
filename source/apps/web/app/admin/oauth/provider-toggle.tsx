"use client";

import { createContext, useActionState, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Banner, Button, ConfirmDialog } from "@repo/ui";
import { useApiAction } from "@/lib/use-api-action";
import type { ProviderFormState } from "./form-types";

const INITIAL: ProviderFormState = { ok: false };
const Refusal = createContext<string | undefined>(undefined);
const Report = createContext<(error: string | undefined) => void>(() => {});

/** Around the list: a refused row says so above the list, not inside its cell. */
export function ProviderToggles({ children }: { children: ReactNode }) {
  const [error, setError] = useState<string>();
  return (
    <Report.Provider value={setError}>
      <Refusal.Provider value={error}>{children}</Refusal.Provider>
    </Report.Provider>
  );
}

export function ToggleRefusal() {
  const error = useContext(Refusal);
  return error ? <Banner tone="error" role="alert" title={error} /> : null;
}

/**
 * The question before an action that switches a provider off: everybody linked to it is signed out.
 * `asks` is false when nobody is linked or nothing goes off; the action then goes through as it is.
 * React calls the action without `onSubmit` for a press from before the page was ready: that one is asked too.
 * `check` is the form's own handler. It runs before the question and not again after it: by then the
 * focus is in the dialog, and an error of the form could not take it from there.
 */
export function useStopQuestion(
  name: string,
  asks: boolean,
  pending: boolean,
  send: (form: FormData) => void,
  check: (event: FormEvent<HTMLFormElement>) => void,
) {
  const form = useRef<HTMLFormElement>(null);
  const confirmed = useRef(false);
  const [open, setOpen] = useState(false);

  function ask() {
    if (!pending) setOpen(true);
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    if (confirmed.current) return;
    check(event);
    if (!asks || event.defaultPrevented) return;
    event.preventDefault();
    ask();
  }

  function action(data: FormData) {
    if (asks && !confirmed.current) ask();
    else send(data);
  }

  const question = (
    <ConfirmDialog
      portal
      open={open && asks}
      onClose={() => setOpen(false)}
      title="사용 중지"
      description="연결된 사용자는 바로 로그아웃됩니다. 이 공급자로만 로그인하던 사람은 다시 켤 때까지 로그인할 수 없습니다. 내 계정도 해당하면 로그인 화면으로 이동합니다."
      target={name}
      confirmLabel="사용 중지"
      pending={pending}
      onConfirm={() => {
        if (!asks || pending) return;
        setOpen(false);
        // The submit event and the action run inside this call: the answer counts for this one only.
        confirmed.current = true;
        form.current?.requestSubmit();
        confirmed.current = false;
      }}
    />
  );
  return { form: { ref: form, action, onSubmit }, question };
}

/** Sends the state the person asked for, never a flip: two who stop it at once do not start it again. */
export function ProviderToggle({ id, name, enabled, linkedUsers }: { id: string; name: string; enabled: boolean; linkedUsers: number }) {
  const [state, action, pending] = useActionState(
    useApiAction<ProviderFormState>({ id: "admin.oauth.toggle", args: [] }),
    INITIAL,
  );
  const report = useContext(Report);
  useEffect(() => {
    if (state !== INITIAL) report(state.error);
  }, [state, report]);
  const { form, question } = useStopQuestion(name, enabled && linkedUsers > 0, pending, action, (event) => {
    if (pending) event.preventDefault();
  });
  return (
    <>
      <form
        {...form}
        aria-busy={pending}
        onSubmit={(event) => {
          form.onSubmit(event);
          // A success answers without a state, so nothing would take an old refusal away. Here and not in the
          // action: React holds back what an action sets until its answer is there.
          if (!event.defaultPrevented) report(undefined);
        }}
      >
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="enabled" value={String(!enabled)} />
        <Button type="submit" size="sm" variant="secondary" pending={pending} pendingLabel={enabled ? "중지 중…" : "시작 중…"}>
          {enabled ? "사용 중지" : "사용 시작"}
        </Button>
      </form>
      {question}
    </>
  );
}

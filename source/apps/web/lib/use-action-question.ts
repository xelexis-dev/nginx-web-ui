"use client";

import { useRef, useState, type FormEvent } from "react";

/**
 * The question before the action of a form. It stands before the action itself and not only before the submit: a press
 * from before the page is ready is kept by React, which then calls the action and no `onSubmit`. Such a press opens
 * the question too. Only the answer in the dialog lets the action through. A question that was asked about another
 * `id` is no longer open. While `blocked` nothing is asked and nothing is sent.
 */
export function useActionQuestion(id: string, action: (form: FormData) => void, blocked: boolean) {
  const form = useRef<HTMLFormElement>(null);
  const confirmed = useRef(false);
  const [askedId, setAskedId] = useState<string | null>(null);

  function ask() {
    if (!blocked) setAskedId(id);
  }

  return {
    form: {
      ref: form,
      // On a ready page the press ends here: what an action sets would wait for any other action that still runs.
      onSubmit(event: FormEvent<HTMLFormElement>) {
        if (confirmed.current && !blocked) return;
        event.preventDefault();
        ask();
      },
      action(data: FormData) {
        if (confirmed.current && !blocked) action(data);
        else ask();
      },
    },
    question: {
      open: askedId === id,
      onClose: () => setAskedId(null),
      onConfirm() {
        if (askedId !== id || blocked) return;
        setAskedId(null);
        // The submit event and the action run inside this call: the answer counts for this one only.
        confirmed.current = true;
        form.current?.requestSubmit();
        confirmed.current = false;
      },
    },
  };
}

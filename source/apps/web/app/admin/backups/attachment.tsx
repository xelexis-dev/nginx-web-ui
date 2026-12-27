"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { Button } from "@repo/ui";
import { API, type Failure } from "./backup-api";

// Keep the browser's native attachment transport, including its save and cancel behavior.
export function Attachment({ endpoint, proofId, automatic = false, disabled, pending, children, onStart, onError }: {
  endpoint: string;
  proofId: string;
  automatic?: boolean;
  disabled?: boolean;
  /** The file was asked for and has not come yet. */
  pending?: boolean;
  children?: ReactNode;
  onStart?: () => void;
  onError: (error: Failure) => void;
}) {
  const target = useId();
  const form = useRef<HTMLFormElement>(null);
  const submitted = useRef(false);
  useEffect(() => {
    if (automatic && !submitted.current) form.current?.requestSubmit();
  }, [automatic]);
  return <>
    <iframe name={target} title="파일 다운로드 응답" hidden onLoad={(event) => {
      if (!submitted.current) return;
      const body = event.currentTarget.contentDocument?.body?.textContent;
      if (!body) return;
      try {
        const { error } = JSON.parse(body) as { error?: Failure };
        if (error?.message && error.code) onError(error);
      } catch {
        onError({ code: "request_failed", message: "내려받기를 시작하지 못했습니다." });
      }
    }} />
    <form ref={form} action={API + endpoint} method="post" target={target}
      onSubmit={() => { submitted.current = true; onStart?.(); }}>
      <input type="hidden" name="proofId" value={proofId} />
      {!automatic && <Button disabled={disabled} pending={pending} pendingLabel="받는 중…" type="submit" variant="ghost" size="sm">{children}</Button>}
    </form>
  </>;
}

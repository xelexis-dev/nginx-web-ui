"use client";

import { startTransition, useActionState, useState } from "react";
import { createPortal } from "react-dom";
import type { BasicFormState } from "@repo/contracts";
import { Banner, Button, ConfirmDialog } from "@repo/ui";
import { useApiAction } from "@/lib/use-api-action";

export const DISCONNECT_RESULT_SLOT = "connected-gateways-result";

export function DisconnectGateway({ id, name }: { id: string; name: string }) {
  const [open, setOpen] = useState(false);
  const revoke = useApiAction<BasicFormState>({
    id: "admin.security.revokeGateway",
    args: [],
  });
  const [state, submit, pending] = useActionState<BasicFormState, FormData>(
    async (previous, form) => {
      const result = await revoke(previous, form);
      setOpen(false);
      return result;
    },
    { ok: false },
  );

  const slot = typeof document === "undefined" ? null : document.getElementById(DISCONNECT_RESULT_SLOT);
  const refusal = <Banner tone="error" role="alert" title={state.error} />;
  return (
    <>
      <Button
        size="sm"
        type="button"
        variant="dangerOutline"
        onClick={(event) => {
          event.currentTarget.focus();
          setOpen(true);
        }}
      >
        연결 끊기
      </Button>
      <ConfirmDialog
        portal
        open={open}
        onClose={() => setOpen(false)}
        title="연결 끊기"
        description="이 게이트웨이는 다시 연결할 때까지 이 서버를 관리할 수 없습니다."
        target={name}
        confirmLabel="연결 끊기"
        pending={pending}
        onConfirm={() => {
          if (!open || pending) return;
          const form = new FormData();
          form.set("id", id);
          startTransition(() => submit(form));
        }}
      />
      {/* An action-local refusal belongs below the action group, outside the table row (DESIGN C15). */}
      {state.error ? (slot ? createPortal(refusal, slot) : refusal) : null}
    </>
  );
}

"use client";

import { useActionState } from "react";
import Link from "next/link";
import { Banner, Button, ConfirmDialog, buttonClassName } from "@repo/ui";
import { useActionQuestion } from "@/lib/use-action-question";
import { useApiAction } from "@/lib/use-api-action";
import resourceStyles from "@/components/resource-layout.module.css";

export function ProviderDetailActions({ id, targetName = id, linkedUsers = 0 }: { id: string; targetName?: string; linkedUsers?: number }) {
  const [state, action, pending] = useActionState(useApiAction<{ ok: boolean; error?: string }>({ id: "admin.oauth.delete", args: [] }), { ok: false });
  const { form, question } = useActionQuestion(id, action, pending);
  return <div className={resourceStyles.detailActions}>
    <div className={resourceStyles.actionRow}>
      <form {...form} aria-busy={pending}>
        <input type="hidden" name="id" value={id} />
        <Button type="submit" variant="dangerOutline" pending={pending} pendingLabel="삭제 중…">삭제</Button>
      </form>
      <Link href={`/admin/oauth/${id}/edit`} className={buttonClassName({ variant: "secondary" })}>수정</Link>
    </div>
    <ConfirmDialog {...question} title="삭제" description={linkedUsers > 0 ? "연결된 사용자는 바로 로그아웃됩니다. 이 공급자로만 로그인하던 사람은 다시 로그인할 수 없습니다. 내 계정도 해당하면 로그인 화면으로 이동합니다." : "이 공급자를 삭제하시겠습니까?"} target={targetName} confirmLabel="삭제" pending={pending} />
    {state.error ? <Banner tone="error" role="alert" title={state.error} /> : null}
  </div>;
}

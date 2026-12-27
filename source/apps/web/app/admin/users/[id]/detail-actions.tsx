"use client";

import { useActionState } from "react";
import { Button, Banner, buttonClassName, ConfirmDialog } from "@repo/ui";
import type { BasicFormState as ActionState } from "@repo/contracts";
import { useActionQuestion } from "@/lib/use-action-question";
import { useApiAction } from "@/lib/use-api-action";
import Link from "next/link";
import resourceStyles from "@/components/resource-layout.module.css";

const INITIAL: ActionState = { ok: false };

/**
 * Detail-page action row for one user: 활성/비활성 토글 + 삭제. 비활성화와 삭제는
 * 확인 창을 거친다. 본인 계정은 두 파괴적 액션(자기 비활성화·자기 삭제)이 서버에서
 * 막히므로 버튼을 보이지 않고, 이유는 `UserDetailView`의 정보에 적는다(활성화는 자신에게
 * 해당 없음 — 로그인=활성).
 */
export function UserDetailActions({
  id,
  targetName = id,
  isSelf,
  enabled,
}: {
  id: string;
  targetName?: string;
  isSelf: boolean;
  enabled: boolean;
}) {
  const [toggleState, toggleAction, togglePending] = useActionState(
    useApiAction<ActionState>({ id: "admin.users.toggle", args: [] }),
    INITIAL,
  );
  const [deleteState, deleteAction, deletePending] = useActionState(
    useApiAction<ActionState>({ id: "admin.users.delete", args: [] }),
    INITIAL,
  );

  const { form, question } = useActionQuestion(id, deleteAction, deletePending || isSelf);

  return (
    <div className={resourceStyles.detailActions}>
      <div className={resourceStyles.actionRow}>
        {isSelf && enabled ? null : enabled ? (
          <DeactivateUserForm
            id={id}
            targetName={targetName}
            action={toggleAction}
            pending={togglePending}
          />
        ) : (
          <form action={toggleAction}>
            <input type="hidden" name="id" value={id} />
            <Button type="submit" variant="secondary" pending={togglePending} pendingLabel="활성화 중…">
              활성화
            </Button>
          </form>
        )}
        {isSelf ? null : (
          <form {...form}>
            <input type="hidden" name="id" value={id} />
            <Button
              type="submit"
              variant="dangerOutline"
              pending={deletePending}
              pendingLabel="삭제 중…"
            >
              삭제
            </Button>
          </form>
        )}
        <Link
          href={`/admin/users/${id}/edit`}
          className={buttonClassName({ variant: "secondary" })}
        >
          수정
        </Link>
      </div>
      <ConfirmDialog
        {...question}
        open={question.open && !isSelf}
        title="삭제"
        description="이 사용자를 삭제하시겠습니까?"
        target={targetName}
        confirmLabel="삭제"
        pending={deletePending || isSelf}
      />
      {toggleState.error ? (
        <Banner tone="error" role="alert" title={toggleState.error} />
      ) : null}
      {deleteState.error ? (
        <Banner tone="error" role="alert" title={deleteState.error} />
      ) : null}
    </div>
  );
}

/** 「비활성화」 revokes every API token of the user and cannot be undone, so it confirms first. */
export function DeactivateUserForm({
  id,
  targetName,
  action,
  pending,
}: {
  id: string;
  targetName: string;
  action: (formData: FormData) => void;
  pending: boolean;
}) {
  const { form, question } = useActionQuestion(id, action, pending);

  return (
    <>
      <form {...form}>
        <input type="hidden" name="id" value={id} />
        <Button type="submit" variant="secondary" pending={pending} pendingLabel="비활성화 중…">
          비활성화
        </Button>
      </form>
      <ConfirmDialog
        {...question}
        title="비활성화"
        description="비활성화하면 이 사용자의 액세스 토큰이 모두 해지됩니다."
        target={targetName}
        confirmLabel="비활성화"
        pending={pending}
      />
    </>
  );
}

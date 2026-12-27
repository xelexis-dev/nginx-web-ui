"use client";

import { useActionState, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import layout from "@/components/page-layout.module.css";
import {
  Banner,
  Button,
  Facts,
  Field,
  Modal,
  StatusBadge,
  Surface,
  TextInput,
  linkClassName,
} from "@repo/ui";
import type { BasicFormState } from "@repo/contracts";
import type { AdminUserView } from "@/lib/admin-api";
import { formError } from "@/components/form-errors";
import { userTarget } from "@/lib/user-name";
import { useApiAction } from "@/lib/use-api-action";

export function AdminUserResultNotice({ message }: { message: string }) {
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    notice.current?.focus();
  }, []);
  return (
    <div ref={notice} tabIndex={-1}>
      <Banner tone="success" title={message} />
    </div>
  );
}

export function AdminTwoFactor({
  user,
  isSelf,
  canReset,
  passkeyCount,
}: {
  user: AdminUserView;
  isSelf: boolean;
  canReset: boolean;
  passkeyCount: number;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Surface
      title="2단계 인증"
      actions={
        user.totpEnabled && !isSelf && canReset ? (
          <Button variant="dangerOutline" size="sm" onClick={() => setOpen(true)}>
            2단계 인증 초기화
          </Button>
        ) : undefined
      }
    >
      <Facts
        items={[
          {
            term: "인증 앱(OTP)",
            value: (
              <StatusBadge tone={user.totpEnabled ? "success" : "neutral"}>
                {user.totpEnabled ? "켜짐" : "설정 안 됨"}
              </StatusBadge>
            ),
          },
        ]}
      />
      {isSelf ? (
        <Link href="/account/2fa" className={linkClassName({ className: layout.sectionLink })}>
          계정 화면에서 관리
        </Link>
      ) : !canReset && user.totpEnabled ? (
        <Banner
          tone="info"
          title="외부 로그인 전용 관리자 계정은 2단계 인증을 초기화할 수 없습니다."
        >
          비밀번호를 사용하는 관리자에게 요청하세요.
        </Banner>
      ) : null}
      {open && user.totpEnabled && !isSelf && canReset ? (
        <ResetDialog
          user={user}
          passkeyCount={passkeyCount}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </Surface>
  );
}

export function ResetDialog({
  user,
  passkeyCount,
  onClose,
}: {
  user: AdminUserView;
  passkeyCount: number;
  onClose: () => void;
}) {
  const id = useId();
  const [state, action, pending] = useActionState(
    useApiAction<BasicFormState>({
      id: "admin.users.resetTwoFactor",
      args: [],
    }),
    { ok: false },
  );
  const password = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!pending) password.current?.focus();
  }, [pending, state]);
  return (
    <Modal
      open
      onClose={onClose}
      dismissible={!pending}
      title={`${userTarget(user)}의 2단계 인증을 초기화하시겠습니까?`}
      icon="danger"
      description={
        passkeyCount
          ? `인증 앱 등록·백업 코드·패스키 ${passkeyCount}개를 모두 삭제하고 액세스 토큰을 모두 해지합니다. 되돌릴 수 없습니다. 로그인이 막힌 계정이라면 2단계 인증을 초기화하기 전에 비밀번호부터 재설정하세요. 다른 사람이 비밀번호를 알고 있을 수 있습니다.`
          : "인증 앱 등록과 백업 코드를 모두 삭제하고 액세스 토큰을 모두 해지합니다. 되돌릴 수 없습니다. 로그인이 막힌 계정이라면 2단계 인증을 초기화하기 전에 비밀번호부터 재설정하세요. 다른 사람이 비밀번호를 알고 있을 수 있습니다."
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            취소
          </Button>
          <Button
            type="submit"
            form={id}
            variant="danger"
            pending={pending}
            pendingLabel="처리 중…"
          >
            2단계 인증 초기화
          </Button>
        </>
      }
    >
      <form id={id} action={action} noValidate>
        <input type="hidden" name="id" value={user.id} />
        <Field
          label="내 관리자 비밀번호"
          htmlFor={`${id}-password`}
          required
          error={state.fieldErrors?.currentPassword}
        >
          <TextInput
            ref={password}
            name="currentPassword"
            type="password"
            autoComplete="current-password"
            required
            disabled={pending}
          />
        </Field>
        {formError(state) ? (
          <Banner tone="error" role="alert" title={state.error} />
        ) : null}
      </form>
    </Modal>
  );
}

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
            2FA 초기화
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
                {user.totpEnabled ? "사용 중" : "미설정"}
              </StatusBadge>
            ),
          },
        ]}
      />
      {isSelf ? (
        <Link href="/account/2fa" className={linkClassName({ className: layout.sectionLink })}>
          계정 화면에서 관리
        </Link>
      ) : !canReset ? (
        <Banner
          tone="info"
          title="외부 로그인 전용 관리자 계정은 2FA를 초기화할 수 없습니다."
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
    if (!pending && (state.error || state.fieldErrors?.currentPassword))
      password.current?.focus();
  }, [pending, state]);
  return (
    <Modal
      open
      onClose={onClose}
      dismissible={!pending}
      title={`${user.email ?? "이메일 없음"}의 2FA를 초기화하시겠습니까?`}
      icon="danger"
      description={
        passkeyCount
          ? `인증 앱 등록·백업 코드·패스키 ${passkeyCount}개와 API 토큰을 모두 삭제하며 되돌릴 수 없습니다.`
          : "인증 앱 등록·백업 코드와 API 토큰을 모두 삭제하며 되돌릴 수 없습니다."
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
            disabled={pending}
            aria-busy={pending || undefined}
          >
            {pending ? "처리 중..." : "2FA 초기화"}
          </Button>
        </>
      }
    >
      <form id={id} action={action}>
        <input type="hidden" name="id" value={user.id} />
        <Field
          label="현재 비밀번호"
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
        {state.error ? (
          <Banner tone="error" role="alert" title={state.error} />
        ) : null}
      </form>
    </Modal>
  );
}

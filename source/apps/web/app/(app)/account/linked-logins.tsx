"use client";
import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import type { BasicFormState } from "@repo/contracts";
import { Time } from "@/components/time/time";
import { rememberScreen } from "@/lib/return-screen";
import { useApiAction } from "@/lib/use-api-action";
import {
  Button,
  Banner,
  ConfirmDialog,
  EmptyState,
  SettingRow,
  SettingRows,
  StatusBadge,
  Surface,
  buttonClassName,
} from "@repo/ui";
import { LAST_LOGIN_METHOD } from "./linked-logins-copy";

const INITIAL: BasicFormState = { ok: false };

export interface LinkedLogin {
  providerId: string;
  name: string;
  linkedAt: Date | null;
}
export function LinkedLoginRow({
  row,
  isLastMethod,
  unlinked = false,
}: {
  row: LinkedLogin;
  isLastMethod: boolean;
  /** The person has just unlinked this login. */
  unlinked?: boolean;
}) {
  const linked = row.linkedAt !== null;
  const [state, action, pending] = useActionState(
    useApiAction<BasicFormState>({
      id: "account.unlink",
      args: [],
    }),
    INITIAL,
  );
  const formRef = useRef<HTMLFormElement>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  useEffect(() => {
    if (state !== INITIAL) setConfirmOpen(false);
  }, [state]);
  return (
    <SettingRow
      label={row.name}
      status={
        <StatusBadge tone={linked ? "success" : "neutral"}>
          {linked ? "연결됨" : "연결 안 됨"}
        </StatusBadge>
      }
      detail={
        linked ? (
          <>
            <Time value={row.linkedAt!} precision="date" /> 연결
            {isLastMethod ? ` · ${LAST_LOGIN_METHOD}` : ""}
          </>
        ) : undefined
      }
      action={
        !linked ? (
          <Link
            href={"/account/linked-logins/new?provider=" + encodeURIComponent(row.providerId)}
            className={buttonClassName({ variant: "secondary", size: "sm" })}
          >
            연결하기
          </Link>
        ) : !isLastMethod ? (
          <>
            <form
              // Not the command: React calls this for a press from before the page was ready, and no `onSubmit`.
              action={() => setConfirmOpen(true)}
              ref={formRef}
              onSubmit={(event) => {
                event.preventDefault();
                setConfirmOpen(true);
              }}
            >
              <input type="hidden" name="providerId" value={row.providerId} />
              <Button
                type="submit"
                variant="dangerOutline"
                size="sm"
                pending={pending}
                pendingLabel="해제 중…"
              >
                연결 해제
              </Button>
            </form>
            <ConfirmDialog
              open={confirmOpen}
              onClose={() => setConfirmOpen(false)}
              title="연결 해제"
              description="다시 연결할 때까지 이 외부 로그인으로 로그인할 수 없습니다. 이 계정의 다른 세션은 모두 로그아웃됩니다."
              target={row.name}
              confirmLabel="연결 해제"
              pendingLabel="해제 중…"
              pending={pending}
              onConfirm={() => {
                if (formRef.current && !pending)
                  startTransition(() =>
                    action(new FormData(formRef.current!)),
                  );
              }}
            />
          </>
        ) : undefined
      }
      message={
        linked && state.error ? <Banner tone="error" title={state.error} />
          : !linked && unlinked ? <Banner tone="success" title="연결을 해제했습니다. 이 계정의 다른 세션은 모두 로그아웃했습니다." />
          : undefined
      }
    />
  );
}
export function LinkedLogins({
  rows,
  hasPassword,
  unlinkedId,
}: {
  rows: LinkedLogin[];
  hasPassword: boolean;
  unlinkedId?: string;
}) {
  // The result of an unlink is said once: neither a reload nor the return after a sign-in repeats it.
  useEffect(() => {
    if (!unlinkedId) return;
    // On a new document the router joins in replaceState only after the effects of the page have run.
    const timer = window.setTimeout(() => {
      const url = new URL(window.location.href);
      if (!url.searchParams.has("unlinked")) return;
      url.searchParams.delete("unlinked");
      url.searchParams.delete("provider");
      window.history.replaceState(null, "", url.toString());
      // The shell has already stored the address with the result in it.
      rememberScreen();
    });
    return () => window.clearTimeout(timer);
  }, [unlinkedId]);
  const count = rows.filter((row) => row.linkedAt !== null).length;
  // One settings group: an untitled Surface; the page title names the group.
  return (
    <Surface>
      {rows.length ? (
        <SettingRows>
          {rows.map((row) => (
            <LinkedLoginRow
              key={row.providerId}
              row={row}
              isLastMethod={row.linkedAt !== null && !hasPassword && count <= 1}
              unlinked={row.providerId === unlinkedId}
            />
          ))}
        </SettingRows>
      ) : (
        <EmptyState description="관리자가 설정한 외부 로그인이 없습니다." />
      )}
    </Surface>
  );
}

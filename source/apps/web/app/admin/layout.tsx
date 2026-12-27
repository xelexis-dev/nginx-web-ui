import { OperationsShell } from "@/components/operations/operations-shell";
import type { ReactNode } from "react";
import { unstable_rethrow } from "next/navigation";
import ErrorBoundary from "@/components/error-boundary";
import { ErrorView } from "@/components/error-view";
import { readPanelSession } from "@/lib/admin-api";
import { GatewayShell } from "@/components/operations/gateway-shell";
import { RefusedView } from "@/components/refused-view";
import { SessionActivity } from "@/components/session-activity";

// Admin-only settings use a dedicated menu in the shared shell.
// 2FA enforcement (when the policy requires it) is handled uniformly by the
// middleware (proxy.ts) via the requires2fa claim, so no gate is needed here.
export const runtime = "nodejs";

export default async function AdminLayout({
  children,
  crumbs,
}: {
  children: ReactNode;
  crumbs?: ReactNode;
}) {
  // 셸 레이아웃의 DB 조회 실패를 여기서 직접 받는다 — 이유는 (app)/layout.tsx 참고.
  // `readPanelSession` 은 로그인이나 2단계 인증이 먼저면 **redirect() 를 던진다.** 그래서
  // `unstable_rethrow` 를 먼저 불러 그 예외를 통과시킨다 — 빼먹으면 로그인 화면 대신
  // 오류 화면이 나온다.
  let session: Awaited<ReturnType<typeof readPanelSession>>;
  try {
    session = await readPanelSession();
  } catch (err) {
    unstable_rethrow(err);
    console.error("[admin-shell] 세션 확인 실패:", err);
    return <ErrorView standalone homeHref="/login" homeLabel="로그인으로" />;
  }

  // The guard of every admin page: `children` is never drawn for another role. Some pages
  // (dashboard, new backup) have no read of their own that would refuse it.
  if (session.user.role !== "admin")
    return <GatewayShell session={session} crumbs={crumbs}><RefusedView /></GatewayShell>;

  return (
    <>
      <SessionActivity gate={(session.user.requires2fa && !session.user.totpEnabled) || session.user.verificationRequired} />
      <OperationsShell
        role={session.user.role}
        email={session.user.email ?? ""}
        target={{ kind: "local" }}
        notifications={false}
        crumbs={crumbs}
      >
        <ErrorBoundary homeHref="/admin" homeLabel="대시보드로 가기">
          {children}
        </ErrorBoundary>
      </OperationsShell>
    </>
  );
}

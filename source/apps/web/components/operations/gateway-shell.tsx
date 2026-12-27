import type { ReactNode } from "react";
import type { SessionView } from "@repo/contracts";
import ErrorBoundary from "@/components/error-boundary";
import { ToastProvider } from "@/components/notifications/toast-provider";
import { SessionActivity } from "@/components/session-activity";
import { readOperationsShellData } from "@/lib/operations-shell-data";
import { OperationsShell } from "./operations-shell";

/** The gateway's own menu and bar, for a layout of another area that cannot draw its frame: a refused admin page, a node that is gone. */
export async function GatewayShell({ session, crumbs, children }: {
  session: SessionView;
  crumbs?: ReactNode;
  children: ReactNode;
}) {
  const { user } = session;
  return (
    <ToastProvider>
      <SessionActivity gate={(user.requires2fa && !user.totpEnabled) || user.verificationRequired} />
      <OperationsShell
        role={user.role}
        email={user.email ?? ""}
        target={{ kind: "local" }}
        data={await readOperationsShellData()}
        crumbs={crumbs}
      >
        <ErrorBoundary homeHref="/" homeLabel="개요로 가기">
          {children}
        </ErrorBoundary>
      </OperationsShell>
    </ToastProvider>
  );
}

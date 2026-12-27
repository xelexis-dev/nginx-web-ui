import type { ReactNode } from "react";
import layout from "@/components/page-layout.module.css";
import {
  Icon,
  Surface,
  Facts,
  StatusBadge,
  linkClassName,
  PageHeader,
} from "@repo/ui";
import Link from "next/link";
import type { AdminUserView } from "@/lib/admin-api";
import { userName } from "@/lib/user-name";
import { RoleBadge } from "@/components/role-badge";
import { UserStatusBadge } from "./user-status-badge";
import { Time } from "@/components/time/time";

// Uses the authenticated Rust API view through the server-side page client.

/** Detail page for one user: email/role/created + 수정/삭제 actions. NEVER renders the password hash. */
export function UserDetailView({
  user,
  isSelf,
  detailActions,
  passkeys,
  twoFactor,
  result,
}: {
  user: AdminUserView;
  isSelf: boolean;
  detailActions: ReactNode;
  passkeys?: ReactNode;
  twoFactor?: ReactNode;
  result?: ReactNode;
}) {
  return (
    <section className={layout.page}>
      <PageHeader
        title={userName(user)}
        status={
          <>
            {/* 「나」 follows the title outside h1, before the status. */}
            {isSelf ? <StatusBadge tone="neutral" size="sm" dot={false}>나</StatusBadge> : null}
            <UserStatusBadge user={user} />
          </>
        }
        eyebrow={
          <>
            {" "}
            <Link
              href="/admin/users"
              className={linkClassName({ variant: "back" })}
            >
              <Icon name="arrowLeft" size={14} />
              사용자 목록
            </Link>{" "}
          </>
        }
        actions={detailActions}
      />

      {result}
      <Surface as="div">
        <Facts
          columns={2}
          items={[
            {
              term: <>역할</>,
              value: (
                <>
                  <RoleBadge role={user.role} />
                </>
              ),
            },
            {
              term: <>만든 때</>,
              value: <Time value={user.createdAt} precision="minutes" />,
            },
            { term: "마지막 접속", value: user.lastSeenAt ? <Time value={user.lastSeenAt} precision="minutes" /> : "—", mono: true },
            // The API refuses both for one's own account: the header leaves the buttons out, the reason stands here.
            ...(isSelf
              ? [
                  { term: "비활성화", value: "본인 계정은 비활성화할 수 없습니다.", wide: true },
                  { term: "삭제", value: "본인 계정은 삭제할 수 없습니다.", wide: true },
                ]
              : []),
          ]}
        />
      </Surface>

      {twoFactor}
      {passkeys}
    </section>
  );
}

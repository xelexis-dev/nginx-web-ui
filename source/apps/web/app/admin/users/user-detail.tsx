import type { ReactNode } from "react";
import layout from "@/components/page-layout.module.css";
import {
  Banner,
  Icon,
  Surface,
  Facts,
  StatusBadge,
  linkClassName,
  PageHeader,
} from "@repo/ui";
import Link from "next/link";
import type { AdminUserView } from "@/lib/admin-api";
import { RoleBadge } from "@/components/role-badge";
import styles from "./users.module.css";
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
        title={
          <>
            {user.email}
            {isSelf ? <span className={styles.youTag}>(나)</span> : null}
          </>
        }
        status={
          <StatusBadge tone={user.enabled ? "success" : "neutral"}>
            {user.enabled ? "활성" : "비활성"}
          </StatusBadge>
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
      {user.enabled && !isSelf ? (
        <Banner tone="warning" title="비활성화하면 이 사용자의 API 토큰도 모두 폐기됩니다." />
      ) : null}
      <Surface as="div">
        <Facts
          columns={2}
          items={[
            { term: <>이메일</>, value: <>{user.email}</> },
            {
              term: <>역할</>,
              value: (
                <>
                  <RoleBadge role={user.role} />
                </>
              ),
            },
            {
              term: <>생성일</>,
              value: <Time value={user.createdAt} precision="minutes" />,
            },
            {
              term: <>상태</>,
              value: (
                <>
                  <StatusBadge
                    tone={user.enabled ? "success" : "neutral"}
                    size="sm"
                  >
                    {user.enabled ? "활성" : "비활성"}
                  </StatusBadge>
                </>
              ),
            },
            { term: "마지막 접속", value: user.lastSeenAt ? <Time value={user.lastSeenAt} precision="minutes" /> : "기록 없음", mono: true },
          ]}
        />
      </Surface>

      {twoFactor}
      {passkeys}
    </section>
  );
}

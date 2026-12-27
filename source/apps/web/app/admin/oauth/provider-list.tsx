import type { ReactNode } from "react";
import layout from "@/components/page-layout.module.css";
import {
  Icon,
  StatusBadge,
  EmptyState,
  Surface,
  buttonClassName,
  Table,
  Th,
  Td,
  Tr,
  PageHeader,
} from "@repo/ui";
import Link from "next/link";

import type { ProviderView } from "./form-types";
import styles from "./oauth.module.css";

// Admin-only. requireRole gates the route server-side (defense in depth alongside
// the admin layout's guard and each action's own guard).
// Reads live DB state on every request; must not be prerendered at build time.

export function ProviderListView({
  providers,
  refusal,
  toggleForm,
}: {
  providers: ProviderView[];
  /** Why a row was not switched, above the list. */
  refusal?: ReactNode;
  toggleForm: (p: ProviderView) => ReactNode;
}) {
  return (
    <section className={layout.page}>
      <PageHeader
        title={<>OAuth 로그인</>}
        actions={
          <>
            {" "}
            <div className={styles.headerActions}>
              <Link
                href="/admin/oauth/new"
                className={buttonClassName({ variant: "primary" })}
              >
                <Icon name="plus" />
                새 공급자
              </Link>
            </div>{" "}
          </>
        }
      />

      {refusal}
      <Surface flush>
        <Table label="OAuth 공급자" density="comfortable" narrow="stacked">
          <thead>
            <Tr>
              <Th>이름</Th>
              <Th>로그인 서버 주소</Th>
              <Th>연동된 사용자</Th>
              <Th>상태</Th>
              <Th />
            </Tr>
          </thead>
          <tbody>
            {providers.length === 0 ? (
              <Tr>
                <Td colSpan={5}>
                  <EmptyState
                    description={
                      <>
                        {" "}
                        등록된 공급자가 없습니다.{" "}
                      </>
                    }
                  />
                </Td>
              </Tr>
            ) : null}
            {providers.map((p) => (
              <Tr key={p.id}>
                <Td cell="primary" wrap>
                  <Link href={`/admin/oauth/${p.id}`}>{p.name}</Link>
                  <div className={styles.rowNote}>{p.id}</div>
                </Td>
                <Td
                  cell="meta"
                  label="로그인 서버 주소"
                  wrap
                  className={styles.mono}
                >
                  {p.issuer}
                </Td>
                <Td cell="meta" label="연동된 사용자">
                  {p.linkedUsers}명
                </Td>
                <Td cell="status" label="상태">
                  <StatusBadge
                    tone={p.enabled ? "success" : "neutral"}
                    size="sm"
                  >
                    {p.enabled ? "사용" : "사용 안 함"}
                  </StatusBadge>
                </Td>
                <Td cell="action" label="작업">
                  {/* 설정을 지우지 않고 버튼만 감추는 스위치. */}
                  {toggleForm(p)}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Surface>
    </section>
  );
}

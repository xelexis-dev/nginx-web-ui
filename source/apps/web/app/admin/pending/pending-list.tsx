import type { ReactNode } from "react";
import { Time, ZoneLabel } from "@/components/time/time";
import layout from "@/components/page-layout.module.css";
import { ResultNotice } from "@/components/result-notice";
import type { PendingUserView } from "@/lib/admin-api";
import { userName } from "@/lib/user-name";
import { ApiFormIconButton } from "@/components/api-form";

import {
  EmptyState,
  Surface,
  Table,
  Th,
  Td,
  Tr,
  PageHeader,
  StatusBadge,
} from "@repo/ui";
import styles from "../oauth/oauth.module.css";
import pendingStyles from "./pending.module.css";

export function PendingListView({
  pending,
  approvalForm,
  rejectionForm,
}: {
  pending: PendingUserView[];
  approvalForm: (u: PendingUserView) => ReactNode;
  rejectionForm: (u: PendingUserView) => ReactNode;
}) {
  const attempts = pending.map((u) => u.createdAt);
  return (
    <section className={layout.page}>
      <PageHeader
        title="승인 대기"
        status={pending.length > 0 ? <StatusBadge tone="neutral" dot={false} size="sm">{pending.length}명</StatusBadge> : undefined}
      />

      <ResultNotice />
      <Surface as="section" flush>
        <Table label="승인 대기">
          <thead>
            <Tr>
              <Th>사용자</Th>
              <Th>공급자</Th>
              <Th>처음 시도<ZoneLabel values={attempts} /></Th>
              <Th>역할</Th>
              <Th />
            </Tr>
          </thead>
          <tbody>
            {pending.length === 0 ? (
              <Tr>
                <Td colSpan={5}>
                  <EmptyState
                    description={<> 승인을 기다리는 사람이 없습니다. </>}
                  />
                </Td>
              </Tr>
            ) : null}
            {pending.map((u) => {
              const info = u;
              const name = userName(u);
              return (
                <Tr key={u.id}>
                  <Td cell="primary" wrap>
                    <div>{name}</div>
                    {info?.email ? (
                      <div className={styles.rowNote}>{info.email}</div>
                    ) : null}
                  </Td>
                  <Td cell="meta" label="공급자">
                    {info?.provider ?? "—"}
                  </Td>
                  <Td cell="meta" label="처음 시도" className={styles.mono}>
                    <Time value={u.createdAt} precision="minutes" column={attempts} />
                  </Td>
                  <Td cell="meta" label="역할">
                    {/* 승인 폼과 같은 form 안에 있어야 고른 역할이 함께 전송된다. */}
                    {approvalForm(u)}
                  </Td>
                  <Td cell="action">
                    <div className={pendingStyles.decision}>
                      <ApiFormIconButton
                        size="sm"
                        form={`approve-${u.id}`}
                        lockedBy={`reject-${u.id}`}
                        variant="secondary"
                        icon="check"
                        label={`${name} 승인`}
                        pendingLabel={`${name} 승인 중`}
                        shownName="승인"
                      />
                      {rejectionForm(u)}
                    </div>
                  </Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      </Surface>
    </section>
  );
}

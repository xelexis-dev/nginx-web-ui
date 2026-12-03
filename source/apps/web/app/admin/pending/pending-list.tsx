import type { ReactNode } from "react";
import { Time, ZoneLabel } from "@/components/time/time";
import layout from "@/components/page-layout.module.css";
import type { PendingUserView } from "@/lib/admin-api";

import {
  EmptyState,
  Surface,
  Button,
  Table,
  Th,
  Td,
  Tr,
  PageHeader,
  StatusBadge,
} from "@repo/ui";
import styles from "../oauth/oauth.module.css";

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

      <Surface as="section" flush>
        <Table label="승인 대기">
          <thead>
            <Tr>
              <Th>사용자</Th>
              <Th>공급자</Th>
              <Th>처음 시도<ZoneLabel values={attempts} /></Th>
              <Th>등급</Th>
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
              return (
                <Tr key={u.id}>
                  <Td cell="primary">
                    <div>{info?.displayName ?? u.email ?? "(이름 없음)"}</div>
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
                  <Td cell="meta" label="등급">
                    {/* 승인 폼과 같은 form 안에 있어야 고른 등급이 함께 전송된다. */}
                    {approvalForm(u)}
                  </Td>
                  <Td cell="action">
                    <div className={styles.actions}>
                      <Button
                        size="sm"
                        type="submit"
                        form={`approve-${u.id}`}
                        variant="secondary"
                      >
                        승인
                      </Button>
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

import { Time, ZoneLabel } from "@/components/time/time";
import type { ReactNode } from "react";
import Link from "next/link";
import {
  Banner,
  EmptyState,
  Icon,
  PageHeader,
  StatusBadge,
  Table,
  Td,
  Th,
  Tr,
  buttonClassName,
} from "@repo/ui";
import type { PasskeyListView, PasskeyRowView } from "@/lib/passkey-api";
import { PasskeyAvailabilityNotice } from "./passkey-availability-notice";
import layout from "@/components/page-layout.module.css";
import styles from "./passkeys.module.css";

export function PasskeyAddress({ row }: { row: PasskeyRowView }) {
  return (
    <span className={styles.address}>
      {row.address}
      {row.unavailableHere ? (
        <StatusBadge tone="neutral" size="sm">
          이 주소에서 사용 불가
        </StatusBadge>
      ) : null}
    </span>
  );
}
export function PasskeyTable({
  rows,
  action,
}: {
  rows: PasskeyRowView[];
  action?: (row: PasskeyRowView) => ReactNode;
}) {
  const used = rows.map((row) => row.lastUsedAt);
  return (
    <Table label="패스키" density="comfortable" layout="fixed" narrow="stacked">
      <colgroup>
        <col className={styles.nameColumn} />
        <col />
        <col className={styles.storageColumn} />
        <col className={styles.createdColumn} />
        <col className={styles.usedColumn} />
        {action ? <col className={styles.actionColumn} /> : null}
      </colgroup>
      <thead>
        <Tr>
          <Th>이름</Th>
          <Th>주소</Th>
          <Th>보관 방식</Th>
          <Th>등록일</Th>
          <Th>최근 사용<ZoneLabel values={used} /></Th>
          {action ? <Th>작업</Th> : null}
        </Tr>
      </thead>
      <tbody>
        {rows.length ? (
          rows.map((row) => (
            <Tr key={row.id}>
              <Td cell="primary" wrap>
                {action ? (
                  row.name
                ) : (
                  <Link
                    href={`/account/passkeys/${encodeURIComponent(row.id)}`}
                  >
                    {row.name}
                  </Link>
                )}
              </Td>
              <Td wrap label="주소">
                <PasskeyAddress row={row} />
              </Td>
              <Td label="보관 방식">
                {row.backupEligible ? "동기화 가능" : "이 기기 전용"}
              </Td>
              <Td wrap label="등록일"><Time value={row.createdAt} precision="date" /></Td>
              <Td wrap label="최근 사용">{row.lastUsedAt ? <Time value={row.lastUsedAt} precision="minutes" column={used} /> : "사용한 적 없음"}</Td>
              {action ? (
                <Td cell="action" label="작업">
                  {action(row)}
                </Td>
              ) : null}
            </Tr>
          ))
        ) : (
          <Tr>
            <Td colSpan={action ? 6 : 5}>
              <EmptyState description="등록한 패스키가 없습니다." />
            </Td>
          </Tr>
        )}
      </tbody>
    </Table>
  );
}
export function AccountPasskeys({
  data,
  role = "viewer",
  removed = false,
}: {
  data: PasskeyListView;
  role?: string;
  removed?: boolean;
}) {
  const count = data.passkeys.length;
  const describe = data.hasPassword || count > 0;
  return (
    <section className={layout.page}>
      <PageHeader
        title="패스키"
        status={
          describe ? (
            <StatusBadge tone="neutral" dot={false} size="sm">
              {count}/10
            </StatusBadge>
          ) : undefined
        }
        description={
          count === 10
            ? "10개를 모두 등록했습니다. 사용하지 않는 패스키를 삭제하세요."
            : undefined
        }
        actions={
          data.hasPassword && data.availability.available && count < 10 ? (
            <Link
              href="/account/passkeys/new"
              className={buttonClassName({ variant: "primary" })}
            >
              <Icon name="plus" />
              패스키 등록
            </Link>
          ) : undefined
        }
      />
      {removed && (
        <Banner tone="success" title="패스키를 삭제했습니다. 이 계정의 다른 세션은 모두 로그아웃했습니다." />
      )}
      <div className={styles.sectionBody}>
        {!data.availability.available ? (
          <PasskeyAvailabilityNotice
            reason={data.availability.reason}
            role={role}
          />
        ) : null}
        {count ? (
          <PasskeyTable rows={data.passkeys} />
        ) : !data.hasPassword ? (
          <EmptyState
            title="등록한 패스키가 없습니다"
            description="외부 로그인만 쓰는 계정은 패스키를 등록할 수 없습니다."
          />
        ) : (
          <EmptyState description="등록한 패스키가 없습니다." />
        )}
      </div>
    </section>
  );
}

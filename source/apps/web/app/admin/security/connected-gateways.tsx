import { Time, ZoneLabel } from "@/components/time/time";
import type { GatewayView } from "@/lib/admin-api";
import { DISCONNECT_RESULT_SLOT, DisconnectGateway } from "./disconnect-gateway";
import {
  EmptyState,
  Surface,
  Table,
  Th,
  Td,
  Tr,
  StatusBadge,
  Banner,
} from "@repo/ui";
import { RoleBadge } from "@/components/role-badge";
import styles from "./connected-gateways.module.css";

/**
 * 이 노드를 원격 제어할 수 있는 게이트웨이 목록.
 *
 * 연결을 끊은 것도 함께 보인다 — "누가 붙어 있나" 만큼 "누가 붙어 있었나" 도 보안
 * 기록이다(사용자 관리에서 비활성 계정을 감추지 않는 것과 같은 관용).
 */
export function ConnectedGateways({ rows }: { rows: GatewayView[] }) {
  const created = rows.map((row) => row.createdAt);
  const used = rows.map((row) => row.lastUsedAt);
  return (
    <Surface
      title="연결된 게이트웨이"
      description="연결을 끊으면 게이트웨이에서 이 서버를 다시 연결해야 합니다."
      flush
    >
      {rows.some((row) => row.legacyOrphaned === true && !row.revokedAt) ? (
        <div className={styles.notice}>
          <Banner
            tone="warning"
            title="관리자와 연결되지 않은 이전 연결입니다. 필요하지 않으면 연결을 끊으세요."
          />
        </div>
      ) : null}
      <Table label="연결된 게이트웨이">
        <thead>
          <Tr>
            <Th>이름</Th>
            <Th>권한</Th>
            <Th>연결된 때<ZoneLabel values={created} /></Th>
            <Th>마지막 사용<ZoneLabel values={used} /></Th>
            <Th>마지막 IP</Th>
            <Th>상태</Th>
            <Th />
          </Tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <Tr>
              <Td colSpan={7}>
                <EmptyState description="연결된 게이트웨이가 없습니다." />
              </Td>
            </Tr>
          ) : null}
          {rows.map((row) => (
            <Tr
              key={row.id}
              className={row.revokedAt ? styles.revoked : undefined}
            >
              <Td cell="primary">{row.name}</Td>
              <Td cell="meta" label="권한">
                <RoleBadge role={row.role} />
              </Td>
              <Td cell="meta" label="연결된 때">
                <Time value={row.createdAt} column={created} />
              </Td>
              <Td cell="meta" label="마지막 사용">
                {row.lastUsedAt
                  ? <Time value={row.lastUsedAt} column={used} />
                  : "—"}
              </Td>
              <Td cell="meta" label="마지막 IP">
                {row.lastUsedIp ?? "—"}
              </Td>
              <Td cell="status" className={styles.statusCell}>
                <div className={styles.status}>
                  <span>
                    {row.revokedAt
                      ? <><StatusBadge tone="neutral" size="sm">연결 끊김</StatusBadge> (<Time value={row.revokedAt} />)</>
                      : <StatusBadge tone="success" size="sm">연결됨</StatusBadge>}
                  </span>
                  {row.legacyOrphaned === true ? (
                    <StatusBadge tone={row.revokedAt ? "neutral" : "warning"}>
                      이전 연결 · 발급자 확인 필요
                    </StatusBadge>
                  ) : null}
                </div>
              </Td>
              <Td cell="action">
                {row.revokedAt ? null : (
                  <DisconnectGateway id={row.id} name={row.name} />
                )}
              </Td>
            </Tr>
          ))}
        </tbody>
      </Table>
      <div id={DISCONNECT_RESULT_SLOT} className={styles.result} />
    </Surface>
  );
}

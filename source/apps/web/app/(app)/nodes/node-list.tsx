import type { ReactNode } from "react";
import { formatRelative } from "@repo/presentation/time";
import { Time } from "@/components/time/time";
import layout from "@/components/page-layout.module.css";
import {
  Icon,
  Banner,
  Surface,
  buttonClassName,
  Table,
  Th,
  Td,
  Tr,
  EmptyState,
  PageHeader,
} from "@repo/ui";
import Link from "next/link";
import type { NodeView } from "@/lib/node-page";
import { ApiForm, ApiFormButton } from "@/components/api-form";
import { NodeStatusBadge } from "@/components/node-error";
import styles from "./nodes.module.css";

/**
 * `lastSeenAt` 은 **성공했을 때만** 갱신된다(`recordProbe` 의 규칙) — 그래서
 * `lastStatus === null` (한 번도 관측되지 않음)과 `lastSeenAt === null` (관측은
 * 됐지만 한 번도 성공하지 못함)은 다른 뜻이고, 문구도 갈라야 한다.
 */
function lastSeenLabel(node: {
  lastStatus: string | null;
  lastSeenAt: string | null;
}): ReactNode {
  // C-21: never checked is a missing value (C11/C14), not a sentence.
  if (node.lastStatus === null) return "—";
  // After an hour the relative word covers too much (「어제」 is 24 to 36 hours): print the time itself.
  if (node.lastSeenAt && Date.now() - Date.parse(node.lastSeenAt) >= 3_600_000)
    return <span><Time value={node.lastSeenAt} precision="minutes" /> 응답함</span>;
  if (node.lastSeenAt)
    // 상대 표기는 그대로 두고, 가리키면 정확한 시각(초·시간대)이 나온다.
    // One element, so the stacked 72 | 1fr row keeps it on one line in the value column.
    return <span><Time value={node.lastSeenAt} label="none">{formatRelative(node.lastSeenAt, Date.now())}</Time> 응답함</span>;
  return "응답한 적 없음";
}

export interface NodeListView {
  nodes: NodeView[];
  canWrite: boolean;
  unpairWarningText: string | null;
}

export interface NodeListProps extends NodeListView {
  /** The API keeps the addresses from a viewer. Not `canWrite`: that is true for admins only, and an editor gets them. */
  showAddress: boolean;
}

export function NodeList({
  nodes: nodeRows,
  canWrite,
  unpairWarningText,
  showAddress,
}: NodeListProps) {
  return (
    <section className={layout.page}>
      <PageHeader
        title={<>노드</>}
        actions={
          <>
            {" "}
            <div className={styles.listActions}>
              {canWrite ? (
                <ApiForm action={{ id: "nodes.refreshStatuses", args: [] }}>
                  <ApiFormButton variant="secondary" pendingLabel="새로고침 중…">
                    상태 새로고침
                  </ApiFormButton>
                </ApiForm>
              ) : null}
              {canWrite ? (
                <Link
                  href="/nodes/new"
                  className={buttonClassName({ variant: "primary" })}
                >
                  <Icon name="plus" />
                  노드 연결
                </Link>
              ) : null}
            </div>{" "}
          </>
        }
      />

      {unpairWarningText ? (
        <Banner
          tone={"warning"}
          title={<>{unpairWarningText}</>}
          role="status"
        ></Banner>
      ) : null}

      <Surface flush>
        <Table label="노드" density="comfortable" narrow="stacked">
          <thead>
            <tr>
              <Th>이름</Th>
              {showAddress ? <Th>주소</Th> : null}
              <Th>상태</Th>
              <Th>마지막 확인</Th>
            </tr>
          </thead>
          <tbody>
            {nodeRows.length === 0 ? (
              <Tr>
                <Td colSpan={showAddress ? 4 : 3}>
                  <EmptyState description="연결된 노드가 없습니다." />
                </Td>
              </Tr>
            ) : null}
            {nodeRows.map((node) => (
              <Tr key={node.id}>
                <Td cell="primary" wrap icon={<Icon name="server" size={16} />}>
                  <Link className={styles.nodeTitle} href={`/nodes/${node.id}`}>
                    {node.name}
                  </Link>
                </Td>
                {showAddress ? (
                  <Td mono wrap label="주소">
                    {node.baseUrl}
                  </Td>
                ) : null}
                <Td cell="status" label="상태">
                  <span className={styles.cellValue}>
                    <NodeStatusBadge status={node.lastStatus} />
                    {node.lastVersion ? (
                      <span className={styles.cellQualifier}>v{node.lastVersion}</span>
                    ) : null}
                  </span>
                </Td>
                <Td wrap label="마지막 확인">
                  {lastSeenLabel(node)}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Surface>
    </section>
  );
}

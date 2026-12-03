import layout from "@/components/page-layout.module.css";
import {
  EmptyState,
  Surface,
  Table,
  Th,
  Td,
  Tr,
  StatusBadge,
  PageHeader,
} from "@repo/ui";
import type { RetentionCleanup } from "@repo/contracts";
import Link from "next/link";
import { Time, ZoneLabel } from "@/components/time/time";
import { NodeHistoryLink } from "./history-time";
import styles from "./history.module.css";

export interface HistoryRowVM {
  id: string;
  /** UTC ISO string; `<Time>` shows it in the installation's zone. */
  iso: string;
  label: string | null;
  /** Omitted entirely (not just `null`) in node context — the node can't resolve `actorId` to an email. */
  actorEmail?: string | null;
  /** All three omitted together in node context — the node's list endpoint doesn't send `data`. */
  upstreamCount?: number;
  serverCount?: number;
  streamCount?: number;
}

export interface HistoryListVM {
  items: HistoryRowVM[];
  /** true: 사용자·Upstreams·Servers·Streams 열도 그린다(로컬). false: 시간·라벨만(노드). */
  showDetails: boolean;
  lastCleanup?: RetentionCleanup | null;
}

export interface HistoryListProps {
  data: HistoryListVM;
  title?: string;
  basePath?: string;
}

export function HistoryList({
  data,
  title = "적용 이력",
  basePath,
}: HistoryListProps) {
  const { items, showDetails } = data;
  const times = items.map((row) => row.iso);

  return (
    <section className={layout.page}>
      <PageHeader title={<>{title}</>} />

      <Surface flush>
        <Table density="comfortable" label="설정 적용 이력">
          <thead>
            <Tr>
              <Th>라벨</Th>
              <Th>시간<ZoneLabel values={times} /></Th>
              {showDetails ? (
                <>
                  <Th>사용자</Th>
                  <Th align="end">Servers</Th>
                  <Th align="end">Upstreams</Th>
                  <Th align="end">Streams</Th>
                </>
              ) : null}
            </Tr>
          </thead>
          <tbody>
            {items.length === 0 ? (
              <Tr>
                <Td colSpan={showDetails ? 6 : 2}>
                  <EmptyState description="적용 이력이 없습니다." />
                </Td>
              </Tr>
            ) : null}
            {items.map((row, index) => (
              <Tr key={row.id} current={index === 0}>
                <Td cell="primary" wrap>
                  <div className={styles.label}>
                    {basePath ? (
                      showDetails ? (
                        <Link href={`${basePath}/${encodeURIComponent(row.id)}`}>{row.label ?? "—"}</Link>
                      ) : (
                        <NodeHistoryLink href={`${basePath}/${encodeURIComponent(row.id)}`} label={row.label} iso={row.iso} />
                      )
                    ) : (
                      <span>{row.label ?? "—"}</span>
                    )}
                    {index === 0 ? (
                      <StatusBadge
                        tone="info"
                        dot={false}
                        className={styles.current}
                      >
                        현재
                      </StatusBadge>
                    ) : null}
                  </div>
                </Td>
                <Td cell="meta" label="시간">
                  <Time value={row.iso} column={times} />
                </Td>
                {showDetails ? (
                  <>
                    <Td cell="meta" label="사용자" wrap>
                      {row.actorEmail ?? "system"}
                    </Td>
                    <Td cell="meta" label="Servers" numeric>
                      {row.serverCount}
                    </Td>
                    <Td cell="meta" label="Upstreams" numeric>
                      {row.upstreamCount}
                    </Td>
                    <Td cell="meta" label="Streams" numeric>
                      {row.streamCount}
                    </Td>
                  </>
                ) : null}
              </Tr>
            ))}
          </tbody>
        </Table>
      </Surface>
    </section>
  );
}

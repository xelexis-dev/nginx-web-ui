import layout from "@/components/page-layout.module.css";
import {
  Icon,
  Surface,
  Facts,
  EmptyState,
  linkClassName,
  PageHeader,
} from "@repo/ui";
import type { NodeHistoryDetailData } from "@repo/contracts";
import type { HistoryDetailView } from "@/lib/overview-views";
import Link from "next/link";
import { ConfigDiffView } from "@/components/config-diff-view";
import { RollbackButton } from "@/app/(app)/history/rollback-button";
import { NodeRollbackButton } from "@/app/(node)/nodes/[id]/history/rollback-button";
import { formatTimeWithZone } from "@repo/presentation/time";
import { Time } from "@/components/time/time";
import { installationTimeZone } from "@/lib/time-zone";
import { HistorySnapshotTabs } from "./history-snapshot-tabs";
import { SnapshotLabel } from "./snapshot-label";
import styles from "@/app/(app)/history/history.module.css";

// Snapshot data and rollback permission come from the authenticated API.

type HistoryDetailProps =
  | { data: HistoryDetailView; node?: never }
  | { data: NodeHistoryDetailData; node: { id: string; name: string; href: string } };

const previousMessages: Partial<Record<NodeHistoryDetailData["comparison"], string>> = {
  previous_deleted: "이전 스냅샷은 노드에서 지워졌습니다.",
  outside_recent: "이전 스냅샷은 최근 100건 밖이라 확인할 수 없습니다.",
};

export function HistoryDetail({ data, node, names, pendingCount }: HistoryDetailProps & {
  names?: Record<string, string>;
  /** Pending changes of this target, read with the page; null or missing means unknown. */
  pendingCount?: number | null;
}) {
  const {
    snapshot: row,
    upstreams: snapUpstreams,
    servers: snapServers,
    streams: snapStreams,
    diff,
    canRollback,
    iso,
  } = data;
  const listHref = node ? `/nodes/${node.id}/history` : "/history";
  const first = "comparison" in data ? data.comparison === "first" : data.isFirst;
  const missingPrevious = "comparison" in data
    ? previousMessages[data.comparison]
    : data.previousPruned ? "이전 스냅샷은 보존 기간이 지나 지워졌습니다." : undefined;
  // A snapshot is named by its time (DESIGN.md §1.3 «Snapshot names»); the client ConfirmDialog takes a string.
  const timeLabel = formatTimeWithZone(iso, installationTimeZone());

  return (
    <section className={`${layout.page} ${styles.detailPage}`}>
      <PageHeader
        title={<Time value={iso} label="none" />}
        actions={
          canRollback && (node ? (
            <NodeRollbackButton
              nodeId={node.id}
              nodeName={node.name}
              snapshotId={row.id}
              iso={iso}
              retryHref={node.href}
              listHref={listHref}
              pendingCount={pendingCount}
            />
          ) : (
            <RollbackButton snapshotId={row.id} confirmLabel={timeLabel} pendingCount={pendingCount} />
          ))
        }
        eyebrow={
          <>
            {" "}
            <Link
              href={listHref}
              className={linkClassName({ variant: "back" })}
            >
              <Icon name="arrowLeft" size={14} />
              적용 이력 목록
            </Link>{" "}
          </>
        }
      />

      <Surface as="div">
        <Facts
          columns={2}
          items={[
            {
              term: <>시간</>,
              value: <Time value={iso} />,
            },
            ...(!node ? [{ term: <>사용자</>, value: <>{data.snapshot.actorEmail ?? "system"}</> }] : []),
            { term: <>라벨</>, value: <SnapshotLabel label={row.label} /> },
          ]}
        />
      </Surface>

      <Surface title="변경 사항 (이전 스냅샷 대비)">
        {missingPrevious ? (
          <EmptyState description={missingPrevious} />
        ) : first ? (
          <EmptyState description="최초 스냅샷입니다." />
        ) : !diff.hasChanges ? (
          <EmptyState description="이전 스냅샷과 같습니다." />
        ) : (
          <ConfigDiffView diff={diff} names={names} variant="panel" />
        )}
      </Surface>

      <HistorySnapshotTabs
        key={listHref + "/" + row.id}
        servers={snapServers}
        upstreams={snapUpstreams}
        streams={snapStreams}
      />
    </section>
  );
}

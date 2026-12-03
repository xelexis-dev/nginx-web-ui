import type { AuditVia } from "@repo/contracts";
import { formatTime } from "@repo/presentation/time";
import { Time, ZoneLabel } from "@/components/time/time";
import { installationTimeZone } from "@/lib/time-zone";
import layout from "@/components/page-layout.module.css";
import {
  EmptyState,
  Icon,
  buttonClassName,
  Button,
  Surface,
  Table,
  Th,
  Td,
  Tr,
  PageHeader,
} from "@repo/ui";
import Link from "next/link";
import { ActionFilter } from "./action-filter";
import styles from "./audit.module.css";

/**
 * Body of the audit list screen. Shared by the local screen
 * (`app/(app)/audit/page.tsx`) and the node-context screen
 * (`app/(node)/nodes/[id]/audit/page.tsx`) — both read data from a different
 * source (local DB vs. `callNode`/`loadNodePage`) but render the same rows.
 * `components/` (not either route group) because both `(app)` and `(node)`
 * import it.
 */

export interface AuditRowVM {
  id: string;
  /** ISO-8601 instant; the list formats it in the installation's zone. */
  at: string;
  actorEmail: string | null;
  /** 사람이 아닌 주체(원격 게이트웨이)의 이름표. actorEmail 이 없을 때만 쓰인다. */
  actorLabel: string | null;
  via?: AuditVia | null;
  action: string;
  target: string | null;
}

export interface AuditListVM {
  items: AuditRowVM[];
  total: number;
  page: number;
  totalPages: number;
  actions: string[];
  /** `""` when no filter is applied — matches `<Select>`'s "전체 액션" option value. */
  actionFilter: string;
}

export function formatAuditActor(row: Pick<AuditRowVM, "actorEmail" | "actorLabel" | "via">): string {
  const name = row.actorEmail ?? row.actorLabel ?? "system";
  return row.via?.kind === "token" ? `${name} · 토큰 ${row.via.name}` : name;
}

/** Pagination/filter links. `basePath` is `/audit` locally, `/nodes/<id>/audit` in node context. */
function buildHref(basePath: string, action: string, page: number): string {
  const params = new URLSearchParams();
  if (action) params.set("action", action);
  if (page > 1) params.set("page", String(page));
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

export function AuditList({
  data,
  basePath,
}: {
  data: AuditListVM;
  basePath: string;
}) {
  const { items, total, page, totalPages, actions, actionFilter } = data;
  const zone = installationTimeZone();
  const times = items.map((row) => row.at);

  return (
    <section className={layout.page}>
      <PageHeader title="감사 로그" />

      <Surface
        flush
        toolbar={
          <div className={styles.toolbar}>
            <ActionFilter
              actions={actions}
              selected={actionFilter}
              basePath={basePath}
            />
            <span className={styles.totalLabel}>
              총 {total.toLocaleString("ko-KR")}건
            </span>
          </div>
        }
      >
        <Table label="감사 로그">
          <thead>
            <Tr>
              <Th>시간<ZoneLabel values={times} /></Th>
              <Th>사용자</Th>
              <Th>액션</Th>
              <Th>대상</Th>
            </Tr>
          </thead>
          <tbody>
            {items.length === 0 ? (
              <Tr>
                <Td colSpan={4}>
                  <EmptyState
                    description={
                      actionFilter
                        ? "해당 액션의 감사 로그가 없습니다."
                        : "감사 로그가 없습니다."
                    }
                  />
                </Td>
              </Tr>
            ) : null}
            {items.map((row) => (
              <Tr key={row.id}>
                <Td cell="primary">
                  <Link href={`${basePath}/${encodeURIComponent(row.id)}`} aria-label={`${formatTime(row.at, zone)} · ${row.action}`}>
                    <Time value={row.at} column={times} />
                  </Link>
                </Td>
                <Td cell="meta" label="사용자">
                  {formatAuditActor(row)}
                </Td>
                <Td cell="meta" label="액션">
                  {row.action}
                </Td>
                <Td cell="meta" label="대상">
                  {row.target ?? "—"}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
        <div className={styles.pagination}>
          {page > 1 ? (
            <Link
              href={buildHref(basePath, actionFilter, page - 1)}
              className={buttonClassName({ variant: "secondary", size: "sm" })}
            >
              <Icon name="arrowLeft" size={14} />
              이전
            </Link>
          ) : (
            <Button type="button" variant="secondary" size="sm" disabled>
              <Icon name="arrowLeft" size={14} />
              이전
            </Button>
          )}
          <span className={styles.pageStatus}>
            {page} / {totalPages}
          </span>
          {page < totalPages ? (
            <Link
              href={buildHref(basePath, actionFilter, page + 1)}
              className={buttonClassName({ variant: "secondary", size: "sm" })}
            >
              다음
              <Icon name="arrowRight" size={14} />
            </Link>
          ) : (
            <Button type="button" variant="secondary" size="sm" disabled>
              다음
              <Icon name="arrowRight" size={14} />
            </Button>
          )}
        </div>
      </Surface>
    </section>
  );
}

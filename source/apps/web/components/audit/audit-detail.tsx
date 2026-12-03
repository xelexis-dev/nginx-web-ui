import type { AuditVia } from "@repo/contracts";
import { formatAuditActor } from "./audit-list";
import { Time } from "@/components/time/time";
import layout from "@/components/page-layout.module.css";
import {
  Icon,
  Surface,
  Facts,
  CodePane,
  EmptyState,
  linkClassName,
  PageHeader,
} from "@repo/ui";
import Link from "next/link";
import { auditDiff } from "@repo/presentation/audit-diff";
import { AuditCompare } from "./audit-compare";

/**
 * Body of the audit detail screen. Shared by the local screen
 * (`app/(app)/audit/[id]/page.tsx`) and the node-context screen
 * (`app/(node)/nodes/[id]/audit/[logId]/page.tsx`) — see audit-list.tsx for
 * why this lives in `components/` instead of either route group.
 */

export interface AuditDetailVM {
  action: string;
  /** ISO-8601 instant. */
  at: string;
  actorEmail: string | null;
  actorLabel: string | null;
  via?: AuditVia | null;
  target: string | null;
  ip: string | null;
  /**
   * Already pretty-printed (or `null` for absent/unprintable). Formatting
   * happens where the VM is built — locally in the page, or inside
   * `toViewModel` for the node page — not here, so a malformed `before`/
   * `after` from the node throws where `loadNodePage` catches it, not mid-render.
   */
  beforeJson: string | null;
  afterJson: string | null;
}

/** Pretty-prints a `before`/`after` value for display. */
export function formatAuditJson(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function AuditDetail({
  data,
  basePath,
}: {
  data: AuditDetailVM;
  basePath: string;
}) {
  const {
    action,
    at,
    target,
    ip,
    beforeJson,
    afterJson,
  } = data;
  const diff = auditDiff(beforeJson, afterJson);

  return (
    <section className={layout.page}>
      <PageHeader
        title={<>{action}</>}
        eyebrow={
          <>
            {" "}
            <Link
              href={basePath}
              className={linkClassName({ variant: "back" })}
            >
              <Icon name="arrowLeft" size={14} />
              감사 로그 목록
            </Link>{" "}
          </>
        }
      />

      <Surface as="div">
        <Facts
          items={[
            { term: <>시간</>, value: <Time value={at} /> },
            {
              term: <>사용자</>,
              value: <>{formatAuditActor(data)}</>,
            },
            { term: <>액션</>, value: <>{action}</> },
            { term: <>대상</>, value: <>{target ?? "—"}</> },
            { term: <>IP</>, value: <>{ip ?? "—"}</> },
          ]}
        />
      </Surface>

      {diff ? (
        <AuditCompare diff={diff} beforeMissing={beforeJson === null} afterMissing={afterJson === null} />
      ) : beforeJson === null && afterJson === null ? (
        <Surface title="변경 내용">
          <EmptyState description="이전 값과 이후 값이 없습니다." />
        </Surface>
      ) : (
        <div className={layout.page}>
          {beforeJson === null
            ? <Surface title="이전"><EmptyState description="이전 값이 없고 이후 값이 비교 크기 제한을 초과했습니다." /></Surface>
            : <CodePane title="이전" code={beforeJson} copyLabel={false} />}
          {afterJson === null
            ? <Surface title="이후"><EmptyState description="이전 값이 비교 크기 제한을 초과했고 이후 값이 없습니다." /></Surface>
            : <CodePane title="이후" code={afterJson} copyLabel={false} />}
        </div>
      )}
    </section>
  );
}

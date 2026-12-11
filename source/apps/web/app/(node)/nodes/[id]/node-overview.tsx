import layout from "@/components/page-layout.module.css";
import {
  Surface,
  Facts,
  KpiRow,
  Icon,
  Banner,
  linkClassName,
  PageHeader,
  StatusBadge,
  buttonClassName,
} from "@repo/ui";
import Link from "next/link";
import {
  NodeErrorCard,
  type NodeErrorCardProps,
} from "@/components/node-error";
import { RoleBadge } from "@/components/role-badge";
import type { NodeView } from "@/lib/node-page";
import styles from "../../../(app)/nodes/nodes.module.css";

/**
 * `GET /api/v1/status` 응답 모양. `app/api/v1/status/route.ts:44-50` 이 정본이다 —
 * 필드를 지어내지 않는다.
 */
interface NodeStatusResponse {
  semver: string;
  counts: { servers: number; streams: number; upstreams: number };
  pending: { count: number; hasBaseline: boolean };
  certificates: { total: number; expiringSoon: number };
  nginx: { configOk: boolean; output: string };
}

export type NodeOverviewView = { node: NodeView; canManage: boolean } & (
  | { ok: true; data: NodeStatusResponse }
  | { ok: false; nodeError: NodeErrorCardProps }
);

/** No polling: this displays the nginx -t result read once by the server route. */
export function NodeOverview({
  id,
  result,
}: {
  id: string;
  result: NodeOverviewView;
}) {
  const { node, canManage: canWrite } = result;
  return (
    <section className={layout.page}>
      <PageHeader
        title={<>{node.name}</>}
        eyebrow={
          <>
            {" "}
            <Link href="/nodes" className={linkClassName({ variant: "back" })}>
              <Icon name="arrowLeft" size={14} />
              노드 목록
            </Link>{" "}
          </>
        }
        actions={
          <>
            {" "}
            {canWrite ? (
              <div className={styles.headerActions}>
                <Link href={`/nodes/${id}/edit`} className={buttonClassName({ variant: "secondary" })}>
                  연결 설정
                </Link>
              </div>
            ) : null}{" "}
          </>
        }
        description={<>{node.baseUrl}</>}
      />

      {!result.ok ? (
        <NodeErrorCard {...result.nodeError} />
      ) : (
        <>
          <KpiRow label="노드 요약" columns={4} items={[
            { label: "리버스 프록시 서버", value: result.data.counts.servers, icon: <Icon name="route" /> },
            { label: "Stream", value: result.data.counts.streams, icon: <Icon name="cable" /> },
            { label: "Upstream", value: result.data.counts.upstreams, icon: <Icon name="upstreams" /> },
            { label: "인증서", value: result.data.certificates.total, icon: <Icon name="shieldCheck" /> },
          ]} />
          <Surface as="div"><Facts layout="strip" items={[
            { term: "버전", value: `v${result.data.semver}` },
            // nginx.configOk is the nginx -t result, not process liveness: 「설정」, not 「실행 중」.
            { term: "nginx 설정", value: result.data.nginx.configOk
              ? <StatusBadge tone="success" size="sm">유효</StatusBadge>
              : <StatusBadge tone="error" size="sm">오류</StatusBadge> },
            { term: "30일 내 만료", value: `${result.data.certificates.expiringSoon}개` },
            { term: "미적용 변경", value: <>
              {!result.data.pending.hasBaseline ? "적용 상태 확인 필요" : result.data.pending.count === 0 ? "없음" : `${result.data.pending.count}건`}
              {!result.data.pending.hasBaseline ? <span className={styles.valueQualifier}>동작 중인 설정을 확인하지 못했습니다. 다시 적용하세요.</span> : null}
            </> },
            // Fixed at pairing, not edited on 연결 설정: shown here as facts.
            { term: "토큰 등급", value: <RoleBadge role={node.tokenRole} /> },
            { term: "이 게이트웨이의 이름", value: node.gatewayName ?? "알 수 없음" },
          ]} /></Surface>

          {/* A passing check is the Facts value above; only a failure gets the Banner with its output. */}
          {!result.data.nginx.configOk ? (
            <Banner
              tone="error"
              title="nginx 설정 오류 — nginx -t 실패"
              output={result.data.nginx.output}
            />
          ) : null}
        </>
      )}
    </section>
  );
}

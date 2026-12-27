import {
  Banner,
  Facts,
  EmptyState,
  Icon,
  InfoTip,
  PageHeader,
  StatusBadge,
  Surface,
  Table,
  Td,
  Th,
  Tr,
  buttonClassName,
} from "@repo/ui";
import Link from "next/link";
import {
  findReservedPortConflict,
  type ReservedPorts,
} from "@repo/presentation/nginx/reserved-ports";
import layout from "@/components/page-layout.module.css";
import ops from "@/app/(app)/reverse-proxy/reverse-proxy.module.css";
import type { ConfigDiff } from "@/lib/config-diff";
import { healthOf, pendingIndex, tlsOf, type HealthVM } from "@/components/reverse-proxy/server-status";
import styles from "./stream.module.css";

/**
 * Stream 목록 화면의 본문. 로컬 화면(`app/(app)/stream/page.tsx`)과 노드 화면
 * (`app/(node)/nodes/[id]/stream/page.tsx`)이 같은 것을 렌더한다 — 데이터
 * 출처와 basePath만 다르다. 설정 적용은 각 화면의 공통 헤더가 담당한다.
 *
 * **이 디렉터리의 CSS 는 「옮긴」 쪽이다** — `(app)/stream/stream.module.css` 를
 * 통째로 여기로 옮겼고 `(app)/stream/` 에는 모듈이 남지 않았다. 왜 옮길 수
 * 있었는지는 `stream.module.css` 헤더에 있다(Upstream 은 못 옮겨서 라우트 그룹
 * 시트를 가져다 쓴 반대 경우다).
 *
 * **불변식: 공유 컴포넌트는 라우트 그룹의 CSS 모듈은 가져다 써도 TS/TSX 는 절대
 * 가져오지 않는다**(`components/upstreams/upstream-list.tsx` 헤더). 포트와
 * 미적용 배지는 서버 목록의 배치 스타일을 공유한다.
 *
 * **`basePath` 하나로 화면 안의 모든 stream 링크가 결정된다.** 노드 경로가
 * `/nodes/<id>/stream`(로컬 `/stream` 과 같은 꼬리)여야 하는 이유가 이것이다.
 */

export interface StreamRowVM {
  id: string;
  listen: number;
  protocol: "tcp" | "udp";
  proxyPass: string;
  enabled: boolean;
  health: HealthVM;
  pending: boolean;
}

export function toStreamRows(
  rows: readonly Omit<StreamRowVM, "health" | "pending">[],
  diff: ConfigDiff | null,
): StreamRowVM[] {
  const pending = pendingIndex(diff, "streams");
  const tls = tlsOf(null, null);
  return rows.map(({ id, listen, protocol, proxyPass, enabled }) => ({
    id,
    listen,
    protocol,
    proxyPass,
    enabled,
    health: healthOf(enabled, tls, pending.skipped.get(id) ?? null),
    pending: pending.changed.has(id),
  }));
}

export interface StreamListVM {
  items: StreamRowVM[];
  /** 「+ 새 Stream」을 보여줄지. 로컬은 `can(session.user.role, …)`, 노드는 `can(effectiveRole, …)`. */
  canWrite: boolean;
}

export interface StreamListProps {
  data: StreamListVM;
  /** `/stream`(로컬) 또는 `/nodes/<id>/stream`(노드). */
  basePath: string;
  /**
   * 이 인스턴스가 이미 듣고 있는 포트. 넘기면 **거기 걸린 행에 경고를 붙인다.**
   *
   * 왜 필요한가: 부팅 가드(`docker/s6-rc.d/nginx/run`)가 예약 포트를 잡은 stream
   * 파일을 격리해 인스턴스를 살리는데, 그 사실이 **`docker logs` 에만** 남으면
   * 운영자는 목록에서 멀쩡해 보이는 행을 보게 된다 — 셸로 들어가야 알 수 있다는
   * 뜻이고, 그건 이 제품이 없애려는 바로 그 작업이다.
   *
   * **노드 화면은 넘기지 않는다** — 그 값은 노드의 env·DB 에서 나오는 것이라
   * 게이트웨이가 알 수 없고, 자기 값으로 판정하면 남의 인스턴스 행에 **틀린 경고**를
   * 붙이게 된다(폼의 `reservedListenPorts` 와 같은 판단).
   */
  reservedPorts?: ReservedPorts;
}

export function StreamList({ data, basePath, reservedPorts }: StreamListProps) {
  const { items, canWrite } = data;

  const conflictOf = (s: StreamRowVM): string | null => {
    if (!reservedPorts) return null;
    return (
      findReservedPortConflict(
        s.listen,
        s.protocol === "udp" ? "stream-udp" : "stream-tcp",
        reservedPorts,
      )?.message ?? null
    );
  };
  const conflicted = items.filter((s) => conflictOf(s) !== null).length;

  return (
    <section className={layout.page}>
      <PageHeader
        title="Stream"
        actions={
          canWrite ? (
            <Link href={`${basePath}/new`} className={buttonClassName()}>
              <Icon name="plus" />새 Stream
            </Link>
          ) : null
        }
      />

      <Facts
        layout="strip"
        items={[
          { term: "Stream", value: items.length },
          { term: "활성", value: items.filter((item) => item.enabled).length },
          {
            term: "TCP",
            value: items.filter((item) => item.protocol === "tcp").length,
          },
          {
            term: "UDP",
            value: items.filter((item) => item.protocol === "udp").length,
          },
        ]}
      />

      {conflicted > 0 ? (
        <Banner
          tone="warning"
          role="status"
          title={`Stream ${conflicted}개의 포트가 다른 곳에서 쓰는 포트와 겹칩니다.`}
        >
          {/* 이 배너는 **부팅 가드가 무엇을 했는지 단정하지 않는다.** 예약 집합은
              `enabled` 를 보지 않고 모으는데(껐다 켜는 경로로 구멍이 돌아오지 않게 —
              `lib/reserved-ports.ts`), 부팅 가드는 **렌더된 파일만** 본다
              (`docker/s6-rc.d/nginx/run`). 그래서 「꺼진 리버스 프록시가 :8443 +
              켜진 stream 이 :8443」이면 가드는 격리하지 않고 그 stream 은 **정상
              동작한다.** 「nginx 가 건너뛰었으므로 동작하지 않습니다」로 쓰면 그
              경우에 화면이 거짓을 말한다. 확실한 것은 조합이 위험하다는 것뿐이다. */}
          표시된 Stream의 포트를 바꾸거나 그 Stream을 삭제한 뒤 다시 적용하세요.
        </Banner>
      ) : null}

      <Surface flush>
        <Table density="comfortable" narrow="stacked" label="Stream">
          <thead>
            <tr>
              <Th>포트</Th>
              <Th>상태</Th>
              <Th>프로토콜</Th>
              <Th>대상</Th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 ? (
              <Tr>
                <Td colSpan={4}>
                  <EmptyState description="등록된 Stream이 없습니다." />
                </Td>
              </Tr>
            ) : null}
            {items.map((s) => {
              const conflict = conflictOf(s);
              return (
                <Tr key={s.id} pending={s.pending}>
                  <Td cell="primary" icon={<Icon name="cable" size={16} />}>
                    <span className={ops.opsName}>
                      <Link href={`${basePath}/${encodeURIComponent(s.id)}`}>{s.listen}</Link>
                      {s.pending ? <StatusBadge tone="info" variant="outline" size="sm" dot={false}>미적용</StatusBadge> : null}
                    </span>
                    {conflict ? (
                      <p className={styles.rowWarning}>{conflict}</p>
                    ) : null}
                  </Td>
                  <Td cell="status" label="상태">
                    {s.health.reason ? (
                      <InfoTip trigger={<StatusBadge tone={s.health.tone}>{s.health.label}</StatusBadge>}>
                        {s.health.reason}
                      </InfoTip>
                    ) : (
                      <StatusBadge tone={s.health.tone}>{s.health.label}</StatusBadge>
                    )}
                  </Td>
                  <Td label="프로토콜">{s.protocol.toUpperCase()}</Td>
                  <Td mono wrap label="대상">
                    {s.proxyPass}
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

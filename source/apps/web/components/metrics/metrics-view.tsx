"use client";

import { rememberScreen } from "@/lib/return-screen";
import { startVisibleInterval } from "@/lib/visible-interval";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  PageHeader,
  Surface,
  StatusBadge,
  Banner,
  Select,
  Table,
  Td,
  Th,
  Tr,
} from "@repo/ui";
import {
  CHART_HEIGHT,
  SeriesKey,
  TimeSeriesChart,
} from "@/components/chart/time-series-chart";
import { isRangeKey, RANGES, type RangeKey } from "@/lib/metrics-view";
import { collectionHealth } from "./health";
import { Time, ZoneLabel } from "@/components/time/time";
import styles from "./metrics.module.css";

// 데이터는 클라이언트에서 가져온다. 서버 컴포넌트로 그리면 범위를 바꿀 때마다
// 전체 페이지가 다시 그려지고, 이 앱에는 Suspense/loading.tsx 관용이 아예 없다
// (루트에 Suspense 를 넣었다가 프리렌더가 깨진 전례가 있다).

const POLL_MS = 30_000;
/** The limit of the server-side reads (`lib/api-client.ts`). A read that never ends would hold back every poll. */
const READ_TIMEOUT_MS = 15_000;
const LOAD_ERROR = "지표를 불러오지 못했습니다. 잠시 후 다시 시도하세요.";

interface GlobalPoint {
  t: number;
  active: number | null;
  requestsPerSec: number | null;
  connectionsPerSec: number | null;
  droppedPerSec: number | null;
}

interface DomainPayload {
  times: number[];
  series: { host: string; points: (number | null)[]; total: number }[];
  otherTotal: number;
  ranking: {
    host: string;
    requests: number;
    bytesSent: number;
    s4xx: number;
    s5xx: number;
  }[];
  source: "minutes" | "hours";
}

interface HealthPayload {
  lastSampleAt: number | null;
  lastBucketAt: number | null;
  unparsedCount: number;
  parseRatio: number | null;
}

interface Payload {
  range: RangeKey;
  global: GlobalPoint[];
  domains: DomainPayload;
  health: HealthPayload;
}

/** 실제 도메인이 아닌 표식을 사람 말로 바꾼다. 숨기지는 않는다 — 진짜 트래픽이다. */
const PSEUDO_HOSTS: Record<string, string> = {
  __no_host_field__: "(옛 형식 · 도메인 기록 없음)",
  __empty_host__: "(Host 헤더 없음)",
  __default_vhost__: "(기본 vhost)",
  __invalid_host__: "(호스트명이 아닌 값)",
  __other__: "(기타 요청)",
};

function hostLabel(host: string): string {
  return PSEUDO_HOSTS[host] ?? host;
}

function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

/** The axis adds the decimals its step needs by itself (`axisLabels`). */
function axisRate(n: number): string {
  if (n >= 100) return n.toFixed(0);
  if (n >= 10) return n.toFixed(1);
  return n.toFixed(2);
}

/** 「0.00」 is said of a real 0 only: one dropped connection in ten minutes is 「0.0017」. */
function formatRate(n: number): string {
  return n > 0 && n < 0.01 ? n.toPrecision(2) : axisRate(n);
}

/** Panels drawn as skeletons of the chart height during the first load and while a newly chosen range is read. */
const SKELETON_PANELS = [
  { title: "활성 연결", wide: false },
  { title: "초당 요청 / 연결", wide: false },
  { title: "초당 드롭된 연결", wide: true },
  { title: "도메인별 요청 수", wide: true },
];

export function MetricsView({
  title,
  initialRange,
  dataPath = "/api/metrics",
  now = Date.now,
}: {
  /** The page title. The view owns the PageHeader: range, collection state and last sample live in it. */
  title: ReactNode;
  initialRange: RangeKey;
  /** 지표를 받아올 경로. 로컬 화면은 기본값(`/api/metrics`)을 그대로 쓰고,
   * 노드 화면은 게이트웨이 중계 라우트(`/api/nodes/[id]/metrics`)를 넘긴다
   * (이 컴포넌트는 클라이언트에서 스스로 fetch 하므로
   * `loadNodePage` 가 데이터를 넘겨줄 수 없다). */
  dataPath?: string;
  /** 수집 상태를 판정할 현재 시각. 미리보기가 고정 표본으로 같은 화면을 그리려고 쓴다. */
  now?: () => number;
}) {
  // Back and Forward mount the view with the kept page data of its first load, so the range in the address wins.
  // It is asked of the router: while a new page is drawn, `window.location` still names the page before it.
  const inAddress = useSearchParams().get("range");
  const [range, setRange] = useState<RangeKey>(isRangeKey(inAddress) ? inAddress : initialRange);
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(
    async (key: RangeKey, signal?: AbortSignal) => {
      // Its own controller, so that `signal.aborted` still means "nobody waits for this answer".
      const request = new AbortController();
      const stop = () => request.abort();
      signal?.addEventListener("abort", stop);
      const limit = setTimeout(stop, READ_TIMEOUT_MS);
      try {
        const res = await fetch(`${dataPath}?range=${key}`, {
          signal: request.signal,
          cache: "no-store",
        });
        if (signal?.aborted) return;
        if (res.status === 401 && res.headers.get("www-authenticate") === 'Session realm="nginx-web-ui"') {
          rememberScreen();
          window.location.assign("/login");
          return;
        }
        if (!res.ok) {
          const body: unknown = await res.json().catch(() => null);
          const failure = body && typeof body === "object" && "error" in body ? body.error : null;
          const message = failure && typeof failure === "object" && "message" in failure
            ? failure.message
            : null;
          if (!signal?.aborted) setError(typeof message === "string" && message.trim() ? message : LOAD_ERROR);
          return;
        }
        const payload: Payload = await res.json();
        if (signal?.aborted) return;
        setData(payload);
        setError(null);
      } catch {
        if (!signal?.aborted) setError(LOAD_ERROR);
      } finally {
        clearTimeout(limit);
        signal?.removeEventListener("abort", stop);
        if (!signal?.aborted) setLoading(false);
      }
    },
    [dataPath],
  );

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    // No read starts while one is open, so a late old answer cannot replace a newer one.
    let reading = false;
    const read = async () => {
      if (reading) return;
      reading = true;
      await load(range, controller.signal);
      reading = false;
    };
    void read();
    // 데이터가 분당 한 번만 바뀌므로 30초면 충분하다(알림 벨과 같은 주기).
    const stop = startVisibleInterval(() => void read(), POLL_MS);
    return () => {
      controller.abort();
      stop();
    };
  }, [range, load]);

  // The charts of the range chosen before never stand under the new one, nor its error.
  function changeRange(next: string) {
    if (next === range) return;
    setRange(next as RangeKey);
    setData(null);
    setError(null);
    setLoading(true);
  }

  // URL 에 범위를 남긴다 — 새로고침·공유에도 같은 화면이 나오게(audit 화면 관용).
  // On a new document the router joins in replaceState in an effect of its root, right after this one. The timer comes
  // after both; without it the entry loses the state of the router, and Back to it changes only the address.
  useEffect(() => {
    const pathname = window.location.pathname;
    const timer = setTimeout(() => {
      const url = new URL(window.location.href);
      if (url.pathname !== pathname) return;
      url.searchParams.set("range", range);
      window.history.replaceState(null, "", url.toString());
      // The shell has already stored the address without this range.
      rememberScreen();
    });
    return () => clearTimeout(timer);
  }, [range]);

  const globalTimes = data?.global.map((p) => p.t) ?? [];
  const ratioOff =
    data?.health.parseRatio !== null && data?.health.parseRatio !== undefined
      ? data.health.parseRatio < 0.5 || data.health.parseRatio > 1.5
      : false;

  const health = data ? collectionHealth(data.health.lastSampleAt, now()) : null;
  // No sample yet: no status and no meta; the charts already say so.
  const sampled = health?.state === "none" ? null : health;

  return (
    <>
    <PageHeader
      title={title}
      status={
        sampled ? (
          <StatusBadge tone={sampled.state === "ok" ? "success" : "warning"}>
            {sampled.text}
          </StatusBadge>
        ) : undefined
      }
      description={
        sampled ? (
          <>마지막 표본 <Time value={sampled.lastSampleAt} precision="timeSeconds" /></>
        ) : undefined
      }
      actions={
        <div className={styles.rangePicker}>
          <Select
            options={RANGES.map((r) => ({ value: r.key, label: r.label }))}
            value={range}
            onChange={changeRange}
            aria-label="표시 범위"
          />
        </div>
      }
    />
    <Surface title="연결과 요청">
      <div className={styles.content}>
      {error && (
        <Banner
          tone="warning"
          title={error}
        />
      )}
      {loading && !data && (
        <div className={styles.panels} role="status" aria-label="불러오는 중">
          {SKELETON_PANELS.map((panel) => (
            <div
              key={panel.title}
              className={`${styles.chartSection}${panel.wide ? ` ${styles.panelWide}` : ""}`}
            >
              <div className={styles.chartHeading}>
                <h3>{panel.title}</h3>
              </div>
              <div className={styles.skeleton} style={{ height: CHART_HEIGHT }} />
            </div>
          ))}
        </div>
      )}

      {data && (
        <>
          {ratioOff && (
            <Banner tone="warning" title="집계 상태 확인">
              <span>
                도메인별 집계가 전체 요청 수와 어긋납니다(비율{" "}
                {data.health.parseRatio!.toFixed(2)}).{" "}
                {data.health.parseRatio! < 0.5
                  ? <>logrotate의 postrotate에 <code>nginx -s reopen</code>을 넣으세요.</>
                  : "관리 화면 도메인을 「집계 제외 도메인」에 넣으세요."}
              </span>
            </Banner>
          )}

          <div className={styles.panels}>
            <div className={styles.chartSection}>
              <TimeSeriesChart
                heading={
                  <div className={styles.chartHeading}>
                    <h3>활성 연결</h3>
                    <ZoneLabel values={globalTimes} small />
                  </div>
                }
                times={globalTimes}
                area
                series={[
                  {
                    key: "active",
                    label: "활성 연결",
                    points: data.global.map((p) => p.active),
                    slot: 0,
                  },
                ]}
                ariaLabel="활성 연결 추이"
                summarize="values"
                emptyLabel="아직 표시할 데이터가 없습니다."
              />
            </div>

            <div className={styles.chartSection}>
              <TimeSeriesChart
                heading={
                  <div className={styles.chartHeading}>
                    <h3>초당 요청 / 연결</h3>
                    <ZoneLabel values={globalTimes} small />
                  </div>
                }
                times={globalTimes}
                format={formatRate}
                axisFormat={axisRate}
                series={[
                  {
                    key: "req",
                    label: "요청/초",
                    points: data.global.map((p) => p.requestsPerSec),
                    slot: 0,
                  },
                  {
                    key: "conn",
                    label: "연결/초",
                    points: data.global.map((p) => p.connectionsPerSec),
                    slot: 2,
                  },
                ]}
                ariaLabel="초당 요청 및 연결 추이"
                summarize="named-series"
              />
            </div>

            <div className={`${styles.chartSection} ${styles.panelWide}`}>
              <TimeSeriesChart
                heading={
                  <div className={styles.chartHeading}>
                    <h3>초당 드롭된 연결</h3>
                    <ZoneLabel values={globalTimes} small />
                  </div>
                }
                times={globalTimes}
                format={formatRate}
                axisFormat={axisRate}
                series={[
                  {
                    key: "drop",
                    tone: "error",
                    label: "드롭/초",
                    points: data.global.map((p) => p.droppedPerSec),
                    slot: 1,
                  },
                ]}
                area
                ariaLabel="초당 드롭된 연결 추이"
                summarize="named-series"
              />
            </div>

            <div className={`${styles.chartSection} ${styles.panelWide}`}>
              <TimeSeriesChart
                heading={
                  <div className={styles.chartHeading}>
                    <h3>도메인별 요청 수</h3>
                    <ZoneLabel values={data.domains.times} small />
                    {data.domains.ranking.length > data.domains.series.length && (
                      <span className={styles.chartNote}>
                        요청이 많은 {data.domains.series.length}개만 선으로 표시
                      </span>
                    )}
                  </div>
                }
                times={data.domains.times}
                series={data.domains.series.map((s, i) => ({
                  key: s.host,
                  label: hostLabel(s.host),
                  points: s.points,
                  slot: i,
                }))}
                ariaLabel="도메인별 요청 수 추이"
                emptyLabel="아직 표시할 데이터가 없습니다."
              />
              {data.domains.series.length > 0 && (
                <p className={styles.chartNote}>
                  마지막 구간은 덜 집계됐을 수 있습니다.
                </p>
              )}

              {data.domains.ranking.length > 0 && (
                <Table label="도메인별 요청 수">
                  <thead>
                    <tr>
                      <Th>도메인</Th>
                      <Th align="end">요청</Th>
                      <Th align="end">전송량</Th>
                      <Th align="end">4xx</Th>
                      <Th align="end">5xx</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.domains.ranking.map((row, i) => {
                      const pseudo = row.host in PSEUDO_HOSTS;
                      return (
                        <Tr key={row.host}>
                          <Td cell="primary">
                            <span className={styles.hostCell}>
                              {/* The chart's slot i: the same colour and line pattern as its line. */}
                              {i < data.domains.series.length && (
                                <SeriesKey slot={i} />
                              )}
                              <span
                                className={`${styles.hostLabel}${pseudo ? ` ${styles.pseudoHost}` : ""}`}
                                title={
                                  hostLabel(row.host)
                                }
                              >
                                {hostLabel(row.host)}
                              </span>
                            </span>
                          </Td>
                          <Td numeric label="요청">
                            {row.requests.toLocaleString("ko-KR")}
                          </Td>
                          <Td numeric label="전송량">
                            {formatBytes(row.bytesSent)}
                          </Td>
                          <Td numeric label="4xx">
                            {row.s4xx.toLocaleString("ko-KR")}
                          </Td>
                          <Td numeric label="5xx">
                            {row.s5xx.toLocaleString("ko-KR")}
                          </Td>
                        </Tr>
                      );
                    })}
                  </tbody>
                </Table>
              )}
            </div>
          </div>
        </>
      )}
      </div>
    </Surface>
    </>
  );
}

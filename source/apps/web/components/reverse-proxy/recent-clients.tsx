"use client";

import { useEffect, useId, useState } from "react";
import type { components } from "@repo/contracts";
import { wouldBlock } from "@repo/presentation/nginx/would-block";
import { Banner, Block, Button, EmptyState, Icon, StatusBadge, Table, Td, Th, Tr } from "@repo/ui";
import { Time, ZoneLabel } from "@/components/time/time";
import styles from "./server-form.module.css";

type RecentClients = components["schemas"]["RecentClients"];
type Unavailable = Extract<RecentClients, { status: "unavailable" }>;
export interface RecentClientsProps {
  path: string;
  stale: boolean;
  mode: "blacklist" | "whitelist";
  entries: string[];
}

const unavailable: Record<Unavailable["reason"], string> = {
  ambiguous: "이 서버의 접속만 골라낼 수 없습니다.",
  no_log: "접속 기록 파일이 없습니다.",
  unreadable: "접속 기록을 읽을 수 없습니다. 파일 권한이나 디스크 상태를 확인하세요.",
  node_too_old: "2.3 이상에서 볼 수 있습니다.",
  not_found: "이 서버를 찾을 수 없습니다. 다른 곳에서 삭제됐을 수 있습니다.",
  busy: "다른 조회가 진행 중입니다. 잠시 뒤 다시 불러오세요.",
};

function basisText(basis: components["schemas"]["RecentClientsBasis"]) {
  return basis.ports.map((port) => `${basis.name}:${port}`).join(", ");
}

export function RecentClientsPanel({ path, stale, mode, entries }: RecentClientsProps) {
  const id = useId();
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{ request: string; data: RecentClients }>();
  const request = `${path}:${refresh}`;
  const data = result?.request === request ? result.data : undefined;
  useEffect(() => {
    const controller = new AbortController();
    const url = `/api/ui/v1/views?${new URLSearchParams({ path })}`;
    async function load() {
      const failure: Unavailable = {
        status: "unavailable", basis: null, savedBasis: null, reason: "unreadable", nodeVersion: null,
      };
      try {
        const response = await fetch(url, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Recent clients unavailable");
        const data: RecentClients = await response.json();
        if (!controller.signal.aborted) setResult({ request, data });
      } catch {
        if (!controller.signal.aborted) setResult({ request, data: failure });
      }
    }
    void load();
    return () => controller.abort();
  }, [path, request]);

  const basis = data?.basis ?? (!data && result?.request.startsWith(`${path}:`) ? result.data.basis : undefined);
  const clients = data?.status === "available" ? data.clients : [];
  const lastSeen = clients.map((client) => client.lastSeen);
  const blocked = new Set(stale ? [] : wouldBlock(clients.map(({ address }) => address), { mode, entries }));
  const hasPeers = clients.some(({ peers }) => peers.length > 0);
  const approximate = data?.status === "available" && data.coverage.attribution === "host";
  const coverage = data?.status === "available" ? data.coverage : null;
  return <Block
    id={id}
    title="최근 접속 주소"
    readOnly
    loading={!data}
    summary={basis ? `${basisText(basis)} 기준` : undefined}
    tag={stale ? <StatusBadge tone="neutral" size="sm" dot={false}>바꾸기 전 기준</StatusBadge>
      : approximate ? <StatusBadge tone="info" size="sm" dot={false}>대략</StatusBadge> : undefined}
    actions={data && <Button type="button" size="sm" variant="ghost" onClick={() => setRefresh(refresh + 1)}>
      <Icon name="refresh" />{data.status === "unavailable" && data.reason === "busy" ? "다시 불러오기" : "새로 고침"}
    </Button>}
  >
    <>
      {!data ? <div className={styles.recentClientsLoading}>
        <p role="status">최근 접속 기록을 읽는 중…</p>
        <span aria-hidden="true" /><span aria-hidden="true" /><span aria-hidden="true" />
      </div> : <>
        {data.status === "unavailable" ? <EmptyState compact description={<span role="status">
          {data.reason === "not_found" ? data.savedBasis ? "적용된 서버 설정이 없습니다."
            : path.startsWith("/nodes/") ? "이 서버를 노드에서 찾을 수 없습니다. 다른 곳에서 삭제됐을 수 있습니다." : unavailable.not_found
            : unavailable[data.reason]}
          {data.reason === "node_too_old" && data.nodeVersion ? ` 이 노드는 ${data.nodeVersion}입니다.` : ""}
        </span>} /> : <>
          {stale ? <Banner
            tone="info"
            role="status"
            title="이 편집에서 실 IP 복원 설정을 바꿔, 막히는 주소 경고를 숨겼습니다"
           />
            : blocked.size > 0 ? <Banner
              tone="warning"
              role="status"
              title={`이 목록으로 막히는 최근 주소 ${blocked.size}곳`}
            >{clients.filter(({ address }) => blocked.has(address)).map(({ address, requests, private: local }) =>
              `${address} (${local ? "사설 주소, " : "요청 "}${requests.toLocaleString("ko-KR")}회)`).join(" · ")}</Banner> : null}
          {clients.length ? <Table label="최근 접속 주소" narrow="stacked">
            <thead><Tr><Th>주소</Th><Th align="end">요청</Th><Th>마지막 접속<ZoneLabel values={lastSeen} /></Th>{hasPeers && <Th>직접 연결한 주소</Th>}</Tr></thead>
            <tbody>{clients.map((client) => <Tr key={client.address}>
              <Td cell="primary" wrap>
                <span className={styles.recentClientAddress}>{client.address}
                  {client.private && <StatusBadge tone="neutral" size="sm" dot={false}>사설 주소</StatusBadge>}
                  {blocked.has(client.address) && <StatusBadge tone="warning" size="sm" dot={false}>◆ 목록에서 막힘</StatusBadge>}
                </span>
              </Td>
              <Td label="요청" numeric>{client.requests.toLocaleString("ko-KR")}</Td>
              <Td label="마지막 접속"><Time value={client.lastSeen} precision="minutes" column={lastSeen} /></Td>
              {hasPeers && <Td label="직접 연결한 주소" wrap>{client.peers.join(", ") || "—"}</Td>}
            </Tr>)}</tbody>
          </Table> : <EmptyState compact description={<span role="status">이 기간에 들어온 요청이 없습니다.</span>} />}
          {coverage?.from && coverage.to && <p className={styles.directiveGroupNote}>
            <Time value={coverage.from} precision="minutes" label="none" /> ~ <Time value={coverage.to} precision="minutes" />
          </p>}
        </>}
      </>}
    </>
  </Block>;
}

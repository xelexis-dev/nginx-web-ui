import { breadcrumbMetadata, type BreadcrumbPageProps } from "@/lib/breadcrumbs";
import type { TargetNoticeData } from "@/components/reverse-proxy/target-notice";
import { PageHeader } from "@repo/ui";
import layout from "@/components/page-layout.module.css";
import { configPreview, type ConfigPreview } from "@/lib/config-preview";
import { can } from "@/lib/permissions";
import { StreamDetail, type StreamDetailVM } from "@/components/streams/stream-detail";
import { loadNodePage } from "@/lib/node-page";
import { routeParam } from "@/lib/route-param";
import { readOperationsShellData } from "@/lib/operations-shell-data";
import { pendingIndex } from "@/components/reverse-proxy/server-status";

// 노드의 stream 상세. `GET /api/v1/streams/:id` 응답과 적용 상태를 읽는다.
// 화면 본문은
// components/streams/stream-detail.tsx — 로컬 상세와 같은 컴포넌트다.
//
// **라우트 파라미터 이름에 주의.** `[id]` 는 노드, `[streamId]` 는 이 화면이 보는
// stream 이다 — 둘 다 `[id]` 로 두면 Next 가 라우트를 거부하고, 이름을 헷갈리면
// 조용히 엉뚱한 걸 불러온다(노드 upstream·감사 상세와 같은 관용).
//
// 로컬은 행이 없으면 `notFound()` 지만 여기서는 노드가 404 를 내고
// `NodeErrorCard` 의 `not_found` 카드가 뜬다 — 스펙 §9 가 정한 모양이다.
export const runtime = "nodejs";

/** `GET /api/v1/streams/:id` 의 `stream`. */
interface NodeStreamDetailResponse extends TargetNoticeData {
  preview?: ConfigPreview;
  stream: { id: string; listen: number; protocol: "tcp" | "udp"; proxyPass: string; enabled: boolean; resolveAtRuntime?: boolean };
}

export function generateMetadata(props: BreadcrumbPageProps) {
  return breadcrumbMetadata("/nodes/[id]/stream/[streamId]", "Stream", props);
}

export default async function NodeStreamDetailPage({
  params,
}: {
  params: Promise<{ id: string; streamId: string }>;
}) {
  const { id, streamId: segment } = await params;
  const streamId = routeParam(segment);
  const basePath = `/nodes/${id}/stream`;

  const detailView = loadNodePage<StreamDetailVM>({
    nodeId: id,
    action: "config:read",
    path: `/api/v1/streams/${encodeURIComponent(streamId)}`,
    // 「다시 시도」는 이 화면, 「목록으로 돌아가기」는 목록이다. 이 항목이
    // 사라져서 카드가 뜬 것이므로 되돌려 보내면 같은 카드가 다시 뜬다.
    retryHref: `${basePath}/${encodeURIComponent(streamId)}`,
    listHref: basePath,
    toViewModel: (raw) => {
      const detail = raw as NodeStreamDetailResponse;
      const { stream, preview } = detail;
      return {
        unresolvedTargets: detail.unresolvedTargets,
        uncheckedTargetCount: detail.uncheckedTargetCount,
        uncheckedTargetPaths: detail.uncheckedTargetPaths,
        id: stream.id,
        preview: configPreview(preview),
        listen: stream.listen,
        protocol: stream.protocol,
        proxyPass: stream.proxyPass,
        resolveAtRuntime: stream.resolveAtRuntime,
        enabled: stream.enabled,
      };
    },
  });
  const [loaded, shell] = await Promise.all([detailView, readOperationsShellData(id)]);

  if (!loaded.ok) return (
    <section className={layout.page}>
      <PageHeader title="Stream" />
      {loaded.render}
    </section>
  );

  // 수정/토글/삭제를 보여줄지는 읽기 권한과 별개다. `resolveNode` 가 계산한
  // `effectiveRole`(= min(사용자, 토큰), 스펙 §8)을 그대로 쓴다 — 목록 화면과
  // 같은 이유로 손으로 재조립하지 않는다.
  const canWrite = can(loaded.effectiveRole, "config:write");

  return (
    <StreamDetail
      skippedReason={shell.available ? pendingIndex(shell.pendingDiff, "streams").skipped.get(loaded.data.id) ?? null : undefined}
      runtimeDns={loaded.runtimeDns}
      data={loaded.data}
      basePath={basePath}
      canWrite={canWrite}
      toggleAction={{ id: "node.toggleNodeStream", args: [id] }}
      deleteAction={{ id: "node.deleteNodeStream", args: [id] }}
    />
  );
}

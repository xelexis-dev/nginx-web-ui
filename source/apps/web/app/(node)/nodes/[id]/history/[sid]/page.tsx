import { breadcrumbMetadata, type BreadcrumbPageProps } from "@/lib/breadcrumbs";
import type { NodeHistoryDetailData } from "@repo/contracts";
import { PageHeader } from "@repo/ui";
import { HistoryDetail } from "@/components/history/history-detail";
import { readNodeCertificateNames } from "@/components/reverse-proxy/certificate-read";
import { diffNames } from "@/lib/config-diff";
import layout from "@/components/page-layout.module.css";
import { loadNodePage } from "@/lib/node-page";
import { routeParam } from "@/lib/route-param";
import { readOperationsShellData } from "@/lib/operations-shell-data";

export const runtime = "nodejs";

export function generateMetadata(props: BreadcrumbPageProps) {
  return breadcrumbMetadata("/nodes/[id]/history/[sid]", "적용 이력", props);
}

export default async function NodeHistoryDetailPage({
  params,
}: {
  params: Promise<{ id: string; sid: string }>;
}) {
  const { id, sid } = await params;
  const segment = encodeURIComponent(routeParam(sid));
  const listHref = `/nodes/${id}/history`;
  const href = `${listHref}/${segment}`;
  const detailView = loadNodePage<NodeHistoryDetailData>({
    nodeId: id,
    action: "config:read",
    path: `/api/v1/history/${segment}`,
    retryHref: href,
    listHref,
    toViewModel: (raw) => raw as NodeHistoryDetailData,
  });
  const [loaded, shell] = await Promise.all([detailView, readOperationsShellData(id)]);

  if (!loaded.ok) {
    return <section className={layout.page}><PageHeader title="적용 이력" />{loaded.render}</section>;
  }

  const { data } = loaded;
  const names = await diffNames(data.diff, data.upstreams, () => readNodeCertificateNames(id));
  return (
    <HistoryDetail
      data={data}
      names={names}
      node={{ id, name: loaded.node.name, href }}
      pendingCount={shell.available ? shell.pendingCount : null}
    />
  );
}

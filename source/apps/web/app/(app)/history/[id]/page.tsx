import { breadcrumbMetadata, type BreadcrumbPageProps } from "@/lib/breadcrumbs";
import { readPageView } from "@/lib/api-page";
import type { HistoryDetailView } from "@/lib/overview-views";
import { HistoryDetail } from "@/components/history/history-detail";
import { readLocalCertificateNames } from "@/components/reverse-proxy/certificate-read";
import { diffNames } from "@/lib/config-diff";
import { readOperationsShellData } from "@/lib/operations-shell-data";
export const runtime = "nodejs";

export function generateMetadata(props: BreadcrumbPageProps) {
  return breadcrumbMetadata("/history/[id]", "적용 이력", props);
}

export default async function HistoryDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [data, shell] = await Promise.all([
    readPageView<HistoryDetailView>("/history/" + encodeURIComponent(id)),
    readOperationsShellData(),
  ]);
  const names = await diffNames(data.diff, data.upstreams, readLocalCertificateNames);
  return <HistoryDetail data={data} names={names} pendingCount={shell.available ? shell.pendingCount : null} />;
}

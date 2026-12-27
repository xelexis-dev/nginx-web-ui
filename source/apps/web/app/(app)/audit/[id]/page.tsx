import { breadcrumbMetadata, type BreadcrumbPageProps } from "@/lib/breadcrumbs";
import { readPageView } from "@/lib/api-page";
import type { AuditDetailView } from "@/lib/overview-views";
import { AuditDetail, formatAuditJson } from "@/components/audit/audit-detail";

export const runtime = "nodejs";

export function generateMetadata(props: BreadcrumbPageProps) {
  return breadcrumbMetadata("/audit/[id]", "감사 로그", props);
}

export default async function AuditDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { log } = await readPageView<AuditDetailView>("/audit/" + encodeURIComponent(id));
  const data = { ...log, at: log.createdAt, beforeJson: formatAuditJson(log.before), afterJson: formatAuditJson(log.after) };
  return <AuditDetail data={data} basePath="/audit" />;
}

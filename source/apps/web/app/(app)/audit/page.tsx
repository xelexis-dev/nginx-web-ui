import { readPageView } from "@/lib/api-page";
import type { AuditListView } from "@/lib/overview-views";
import { AuditList } from "@/components/audit/audit-list";

export const runtime = "nodejs";

export const metadata = { title: "감사 로그" };

export default async function AuditPage({ searchParams }: { searchParams: Promise<{ page?: string; action?: string }> }) {
  const view = await readPageView<AuditListView>("/audit", await searchParams);
  const data = { ...view, items: view.items.map(row => ({ ...row, at: row.createdAt })) };
  return <AuditList data={data} basePath="/audit" />;
}

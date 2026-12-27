import { breadcrumbMetadata, type BreadcrumbPageProps } from "@/lib/breadcrumbs";
import { readPageView } from "@/lib/api-page";
import { NodeOverview, type NodeOverviewView } from "./node-overview";
export const runtime = "nodejs";

export function generateMetadata(props: BreadcrumbPageProps) {
  return breadcrumbMetadata("/nodes/[id]", "노드 요약", props);
}

// A single read: nginx -t must never be triggered by a polling loop.
export default async function NodeDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await readPageView<NodeOverviewView>(`/nodes/${id}`);
  return <NodeOverview id={id} result={result} />;
}

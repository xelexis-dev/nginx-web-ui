import { breadcrumbMetadata, type BreadcrumbPageProps } from "@/lib/breadcrumbs";
import { RefusedView } from "@/components/refused-view";
import { readRefusableView } from "@/lib/api-page";
import type { NodeView } from "@/lib/node-page";
import { NodeEditView } from "./node-edit-view";
export const runtime = "nodejs";

export function generateMetadata(props: BreadcrumbPageProps) {
  return breadcrumbMetadata("/nodes/[id]/edit", "연결 설정", props);
}

export default async function EditNodePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const view = await readRefusableView<{ node: NodeView }>(`/nodes/${id}/edit`);
  if (!view) return <RefusedView />;
  return <NodeEditView node={view.node} />;
}

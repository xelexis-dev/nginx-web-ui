import { RefusedView } from "@/components/refused-view";
import { readRefusableView } from "@/lib/api-page";
import { NodeNewView } from "../node-new-view";
export const runtime = "nodejs";

export const metadata = { title: "노드 연결" };

export default async function NewNodePage() {
  const view = await readRefusableView<{ defaultGatewayName: string }>("/nodes/new");
  if (!view) return <RefusedView />;
  return <NodeNewView defaultGatewayName={view.defaultGatewayName} />;
}

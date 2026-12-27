import { readSession } from "@/lib/api-client";
import { readPageView } from "@/lib/api-page";
import { can } from "@/lib/permissions";
import { NodeList, type NodeListView } from "./node-list";
export const runtime = "nodejs";

export const metadata = { title: "노드" };

export default async function NodesPage({ searchParams }: {
  searchParams: Promise<{ unpairWarning?: string }>;
}) {
  const data = await readPageView<NodeListView>("/nodes", await searchParams);
  const { user } = await readSession();
  return <NodeList {...data} showAddress={can(user.role, "config:write")} />;
}

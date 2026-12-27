import layout from "@/components/page-layout.module.css";
import { PageHeader } from "@repo/ui";
import { RefusedView } from "@/components/refused-view";
import { readRefusableView } from "@/lib/api-page";
import { UpstreamForm } from "@/components/upstreams/upstream-form";
import type { UpstreamItemView } from "@/components/reverse-proxy/control-view";

export const runtime = "nodejs";

export const metadata = { title: "Upstream 수정" };

export default async function EditUpstreamPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const view = await readRefusableView<UpstreamItemView>(
    "/reverse-proxy/upstreams/" + encodeURIComponent(id) + "/edit",
  );
  if (!view) return <RefusedView />;
  const { upstream, runtimeDns } = view;
  const servers = Array.isArray(upstream.servers)
    ? (upstream.servers as string[])
    : [];
  return (
    <section className={layout.page}>
      <PageHeader
        title="Upstream 수정"
        description={upstream.name}
      />
      <UpstreamForm
        runtimeDns={runtimeDns}
        action={{ id: "upstreams.updateUpstream", args: [] }}
        defaultValues={{
          id: upstream.id,
          version: upstream.version,
          name: upstream.name,
          servers,
          resolveAtRuntime: upstream.resolveAtRuntime,
        }}
        cancelHref={"/reverse-proxy/upstreams/" + upstream.id}
      />
    </section>
  );
}

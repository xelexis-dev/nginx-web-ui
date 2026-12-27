import layout from "@/components/page-layout.module.css";
import { PageHeader } from "@repo/ui";
import { RefusedView } from "@/components/refused-view";
import { readRefusableView } from "@/lib/api-page";
import type { ControlPermissions } from "@/components/reverse-proxy/control-view";
import { UpstreamForm } from "@/components/upstreams/upstream-form";

export const runtime = "nodejs";

export const metadata = { title: "새 Upstream" };

/** Create page for an upstream. On success `createUpstream` redirects to the new upstream's detail page. */
export default async function NewUpstreamPage() {
  const view = await readRefusableView<ControlPermissions>(
    "/reverse-proxy/upstreams/new",
  );
  if (!view) return <RefusedView />;
  const { runtimeDns } = view;

  return (
    <section className={layout.page}>
      <PageHeader
        title="새 Upstream"
      />

      <UpstreamForm
        runtimeDns={runtimeDns}
        action={{ id: "upstreams.createUpstream", args: [] }}
        cancelHref="/reverse-proxy/upstreams"
      />
    </section>
  );
}

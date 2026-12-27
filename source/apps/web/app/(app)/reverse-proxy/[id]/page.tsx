import { breadcrumbMetadata, type BreadcrumbPageProps } from "@/lib/breadcrumbs";
import { readPageView } from "@/lib/api-page";
import { ServerDetail, type ServerDetailVM } from "@/components/reverse-proxy/server-detail";
import { storedConfig } from "@/components/reverse-proxy/server-vm";
import type { ServerDetailView } from "@/components/reverse-proxy/control-view";
import { readOperationsShellData } from "@/lib/operations-shell-data";
import { pendingIndex, tlsForDetail } from "@/components/reverse-proxy/server-status";

export const runtime = "nodejs";

export function generateMetadata(props: BreadcrumbPageProps) {
  return breadcrumbMetadata("/reverse-proxy/[id]", "리버스 프록시", props);
}

export default async function ServerDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [view, shell] = await Promise.all([
    readPageView<ServerDetailView>("/reverse-proxy/" + encodeURIComponent(id)),
    readOperationsShellData(),
  ]);
  const { server } = view;
  const cert = view.certificates.find(cert => cert.id === server.certificateId);
  const data: ServerDetailVM = {
    ...server,
    preview: view.preview,
    config: storedConfig(server.config),
    upstreams: view.upstreams.map(upstream => ({ ...upstream, servers: Array.isArray(upstream.servers) ? upstream.servers as string[] : [] })),
    tls: tlsForDetail(server.certificateId, cert ?? null),
    cert: cert ? {
      id: cert.id, domains: Array.isArray(cert.domains) ? cert.domains as string[] : [],
      staging: cert.staging, issued: cert.status === "issued", held: cert.held === "first", tlsReady: cert.tlsReady,
    } : null,
    selfProxyNotice: view.selfProxyNotice,
    selfProxyUncheckedPaths: view.selfProxyUncheckedPaths,
    unresolvedTargets: view.unresolvedTargets,
    uncheckedTargetCount: view.uncheckedTargetCount,
    uncheckedTargetPaths: view.uncheckedTargetPaths,
  };
  return (
    <ServerDetail
      skippedReason={shell.available ? pendingIndex(shell.pendingDiff).skipped.get(server.id) ?? null : undefined}
      runtimeDns={view.runtimeDns}
      data={data}
      basePath="/reverse-proxy"
      configOrigin="this-instance"
      write={view.canWrite ? {
        editHref: "/reverse-proxy/" + server.id + "/edit",
        toggleAction: { id: "reverse-proxy.toggleServer", args: [] },
        deleteAction: { id: "reverse-proxy.deleteServer", args: [] },
      } : null}
    />
  );
}

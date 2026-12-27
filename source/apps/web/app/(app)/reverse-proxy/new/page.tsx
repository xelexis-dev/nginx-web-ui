import layout from "@/components/page-layout.module.css";
import { PageHeader } from "@repo/ui";
import { RefusedView } from "@/components/refused-view";
import { readRefusableView } from "@/lib/api-page";
import type { ServerOptionsView } from "@/components/reverse-proxy/control-view";
import { ServerForm } from "@/components/reverse-proxy/server-form";
import { toCertificateOptions } from "@/components/reverse-proxy/server-form-vm";
import { getServerTemplate } from "../server-templates";

export const runtime = "nodejs";

export const metadata = { title: "새 서버" };

/**
 * Create page for a reverse-proxy server. `?template=<id>`가 있으면 해당
 * 템플릿의 defaults로 폼 전체를 프리필한다(무효 id는 조용히 무시 — 빈 폼).
 * On success `createServer` redirects to the new server's detail page.
 */
export default async function NewServerPage({
  searchParams,
}: {
  searchParams: Promise<{ template?: string }>;
}) {
  const view = await readRefusableView<ServerOptionsView>("/reverse-proxy/new");
  if (!view) return <RefusedView />;

  const { template: templateId } = await searchParams;
  const template = templateId ? getServerTemplate(templateId) : undefined;
  const templateDefaults = template
    ? {
        serverName: "",
        listen: template.defaults.listen,
        upstreamId: null,
        proxyPass: template.defaults.proxyPass ?? null,
        locations: template.defaults.locations,
        serverDirectives: template.defaults.serverDirectives,
        locationDirectives: template.defaults.locationDirectives,
      }
    : undefined;

  const certificates = toCertificateOptions(view.certificates);

  return (
    <section className={layout.page}>
      <PageHeader title="새 서버" />

      <ServerForm
        runtimeDns={view.runtimeDns}
        action={{ id: "reverse-proxy.createServer", args: [] }}
        upstreams={view.upstreams.map((u) => ({
          id: u.id,
          name: u.name,
          resolveAtRuntime: u.resolveAtRuntime,
        }))}
        certificates={certificates}
        defaultValues={templateDefaults}
        cancelHref="/reverse-proxy"
      />
    </section>
  );
}

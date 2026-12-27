import layout from "@/components/page-layout.module.css";
import { PageHeader } from "@repo/ui";
import { RefusedView } from "@/components/refused-view";
import { readRefusableView } from "@/lib/api-page";
import { StreamForm } from "@/components/streams/stream-form";
import type { StreamEditView } from "@/components/reverse-proxy/control-view";

export const runtime = "nodejs";

export const metadata = { title: "Stream 수정" };

export default async function EditStreamPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const view = await readRefusableView<StreamEditView>("/stream/" + encodeURIComponent(id) + "/edit");
  if (!view) return <RefusedView />;
  const { stream, reservedPorts, runtimeDns } = view;
  return (
    <section className={layout.page}>
      <PageHeader title={<>Stream 수정</>} description={`${stream.listen}/${stream.protocol.toUpperCase()}`} />
      <StreamForm
        runtimeDns={runtimeDns}
        action={{ id: "stream.updateStream", args: [] }}
        defaultValues={{ id: stream.id, version: stream.version, listen: stream.listen, protocol: stream.protocol, proxyPass: stream.proxyPass, resolveAtRuntime: stream.resolveAtRuntime }}
        cancelHref={"/stream/" + stream.id}
        reservedUdpListenPorts={reservedPorts.processUdp ?? []}
        reservedListenPorts={[...reservedPorts.process, ...reservedPorts.http]}
      />
    </section>
  );
}

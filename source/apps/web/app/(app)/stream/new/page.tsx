import layout from "@/components/page-layout.module.css";
import { PageHeader } from "@repo/ui";
import { RefusedView } from "@/components/refused-view";
import { readRefusableView } from "@/lib/api-page";
import type { StreamOptionsView } from "@/components/reverse-proxy/control-view";
import { StreamForm } from "@/components/streams/stream-form";

export const runtime = "nodejs";

export const metadata = { title: "새 Stream" };

/** Create page for an L4 stream. On success `createStream` redirects to the new stream's detail page. */
export default async function NewStreamPage() {
  const view = await readRefusableView<StreamOptionsView>("/stream/new");
  if (!view) return <RefusedView />;
  const { reservedPorts, runtimeDns } = view;

  return (
    <section className={layout.page}>
      <PageHeader title={<>새 Stream</>} />

      {/* 로컬 인스턴스라 예약 포트의 실제 숫자를 안다 — 폼이 그 숫자를 그대로 보여준다. */}
      <StreamForm
        runtimeDns={runtimeDns}
        action={{ id: "stream.createStream", args: [] }}
        cancelHref="/stream"
        reservedUdpListenPorts={reservedPorts.processUdp ?? []}
        reservedListenPorts={[...reservedPorts.process, ...reservedPorts.http]}
      />
    </section>
  );
}

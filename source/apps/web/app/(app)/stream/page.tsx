import { readPageView } from "@/lib/api-page";
import { readConfigDiff } from "@/lib/config-diff";
import { StreamList, toStreamRows } from "@/components/streams/stream-list";
import type { StreamListView } from "@/components/reverse-proxy/control-view";

export const runtime = "nodejs";

export const metadata = { title: "Stream" };

export default async function StreamPage() {
  const view = await readPageView<StreamListView>("/stream");
  return (
    <StreamList
      data={{ items: toStreamRows(view.streams, readConfigDiff(view.pending.diff)), canWrite: view.canWrite }}
      basePath="/stream"
      reservedPorts={view.reservedPorts}
    />
  );
}

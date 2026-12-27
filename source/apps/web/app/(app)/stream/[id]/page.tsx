import { breadcrumbMetadata, type BreadcrumbPageProps } from "@/lib/breadcrumbs";
import { readPageView } from "@/lib/api-page";
import { StreamDetail } from "@/components/streams/stream-detail";
import type { StreamDetailView } from "@/components/reverse-proxy/control-view";
import { readOperationsShellData } from "@/lib/operations-shell-data";
import { pendingIndex } from "@/components/reverse-proxy/server-status";

export const runtime = "nodejs";

export function generateMetadata(props: BreadcrumbPageProps) {
  return breadcrumbMetadata("/stream/[id]", "Stream", props);
}

export default async function StreamDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [view, shell] = await Promise.all([
    readPageView<StreamDetailView>("/stream/" + encodeURIComponent(id)),
    readOperationsShellData(),
  ]);
  return (
    <StreamDetail
      skippedReason={shell.available ? pendingIndex(shell.pendingDiff, "streams").skipped.get(view.stream.id) ?? null : undefined}
      runtimeDns={view.runtimeDns}
      data={{
        ...view.stream,
        preview: view.preview,
        unresolvedTargets: view.unresolvedTargets,
        uncheckedTargetCount: view.uncheckedTargetCount,
        uncheckedTargetPaths: view.uncheckedTargetPaths,
      }}
      basePath="/stream"
      canWrite={view.canWrite}
      toggleAction={{ id: "stream.toggleStream", args: [] }}
      deleteAction={{ id: "stream.deleteStream", args: [] }}
    />
  );
}

import { readPageApi } from "@/lib/api-page";
import { API, type BackupSchema } from "../backup-api";
import { ArchiveDetail } from "../backup-views";

export default async function BackupDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const archive = await readPageApi<BackupSchema<"BackupArchiveDetail">>(`${API}/${encodeURIComponent(id)}`);
  return <ArchiveDetail archive={archive} />;
}

import { notFound } from "next/navigation";
import { readPageApi } from "@/lib/api-page";
import { API, BACKUPS, KIND, backupSize, protectionReason, type BackupSchema, type ProofOptions } from "../../backup-api";
import { Time } from "@/components/time/time";
import { BackupOperation } from "../../backup-operation";

export default async function BackupActionPage({ params }: { params: Promise<{ id: string; action: string }> }) {
  const { id, action } = await params;
  if (action !== "download" && action !== "delete") notFound();
  const [archive, options] = await Promise.all([
    readPageApi<BackupSchema<"BackupArchiveDetail">>(`${API}/${encodeURIComponent(id)}`),
    readPageApi<ProofOptions>(`${API}/proof`),
  ]);
  if (!archive.filePresent || archive.result !== "verified") notFound();
  const protectedReason = action === "delete" ? protectionReason(archive.protection) : undefined;
  return <BackupOperation command={{ action, id: archive.id }} options={options} back={`${BACKUPS}/${archive.id}`}
    title={action === "download" ? "백업 내려받기" : "백업 삭제"}
    description={<><Time value={archive.createdAt} label="none" /> {KIND[archive.kind]} 백업 · {backupSize(archive.sizeBytes)}{archive.keyId && <> · 키 {archive.keyId}</>}</>}
    archiveKeyId={archive.keyId} protectedReason={protectedReason} />;
}

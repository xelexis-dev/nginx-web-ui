import { notFound } from "next/navigation";
import { readPageApi } from "@/lib/api-page";
import { API, BACKUPS, type ProofOptions } from "../../../backup-api";
import { BackupOperation } from "../../../backup-operation";
import type { Key } from "../../key-pages";

export const metadata = { title: "백업 키 내보내기" };

export default async function BackupKeyActionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [keys, options] = await Promise.all([
    readPageApi<Key[]>(`${API}/keys`),
    readPageApi<ProofOptions>(`${API}/proof`),
  ]);
  const item = keys.find((key) => key.id === id);
  if (!item) notFound();
  return <BackupOperation command={{ action: "export", id: item.id }} options={options}
    back={`${BACKUPS}/keys/${item.id}`} title="백업 키 내보내기" description={`키 ${item.id} · 이 서버의 백업 ${item.archiveCount}개`} />;
}

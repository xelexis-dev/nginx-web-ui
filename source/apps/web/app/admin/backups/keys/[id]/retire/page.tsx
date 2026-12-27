import { Time } from "@/components/time/time";
import { notFound } from "next/navigation";
import { readPageApi } from "@/lib/api-page";
import { API, BACKUPS, type ProofOptions } from "../../../backup-api";
import { BackupOperation } from "../../../backup-operation";
import type { Key } from "../../key-pages";

export const metadata = { title: "키 폐기" };

export default async function BackupKeyActionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [keys, options] = await Promise.all([
    readPageApi<Key[]>(`${API}/keys`),
    readPageApi<ProofOptions>(`${API}/proof`),
  ]);
  const item = keys.find((key) => key.id === id);
  if (!item) notFound();
  if (item.current || item.archiveCount > 0 || !item.savedAt) notFound();
  return <BackupOperation command={{ action: "retire", id: item.id }} options={options}
    back={`${BACKUPS}/keys/${item.id}`} title="키 폐기" retiredExportAt={item.savedAt}
    description={<>키 {item.id} · 이 서버의 백업 0개 · <Time value={item.savedAt} precision="date" /> 내보냄</>} />;
}

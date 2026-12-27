import { readPageApi } from "@/lib/api-page";
import { API, BACKUPS, type ProofOptions } from "../../backup-api";
import type { Key } from "../key-pages";
import { BackupOperation } from "../../backup-operation";

export const metadata = { title: "새 키" };

export default async function RotateBackupKeyPage() {
  const [keys, options] = await Promise.all([
    readPageApi<Key[]>(`${API}/keys`),
    readPageApi<ProofOptions>(`${API}/proof`),
  ]);
  const current = keys.find((key) => key.current);
  return <BackupOperation command={{ action: "rotate" }} title="새 키" options={options} back={`${BACKUPS}/keys`}
    currentKeyExportHref={current && !current.savedAt ? `${BACKUPS}/keys/${current.id}/export` : undefined}
    description={current ? `지금 키 ${current.id} · 이 서버의 백업 ${current.archiveCount}개` : undefined} />;
}

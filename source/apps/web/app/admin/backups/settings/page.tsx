import { readPageApi } from "@/lib/api-page";
import { API, type BackupSchema, type Settings, type ProofOptions } from "../backup-api";
import type { RestoreRecord } from "../restore-notice";
import { BackupSettings } from "./settings-form";

export const metadata = { title: "자동 백업 설정" };

export default async function BackupSettingsPage() {
  const [settings, options, { restore }] = await Promise.all([
    readPageApi<Settings>(`${API}/settings`),
    readPageApi<ProofOptions>(`${API}/proof`),
    readPageApi<{ restore: RestoreRecord | null }>(`${API}/restore`),
  ]);
  const key = restore && (await readPageApi<BackupSchema<"BackupKey">[]>(`${API}/keys`)).find((key) => key.current);
  return <BackupSettings key={`${restore?.epoch ?? ""}:${key?.id ?? ""}:${settings.location}`}
    settings={settings} options={options} restore={restore} currentKey={key || undefined} />;
}

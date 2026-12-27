import { ToastProvider, ToastViewport } from "@/components/notifications/toast-provider";
import { apiRead } from "@/lib/api-client";
import { readPageApi } from "@/lib/api-page";
import { type RestoreRecord } from "./restore-notice";
import { BackupList } from "./backup-list";
import { API, type BackupSchema } from "./backup-api";

export const metadata = { title: "백업" };

export default async function BackupsPage({ searchParams }: { searchParams: Promise<{ request?: string }> }) {
  const [{ request }, data, { restore }] = await Promise.all([
    searchParams, readPageApi<BackupSchema<"BackupList">>(API), readPageApi<{ restore: RestoreRecord | null }>(`${API}/restore`),
  ]);
  // As on the overview: a number in the notice, so its failed read never takes the page away.
  const holds = restore && !restore.acknowledgedAt
    ? await apiRead<BackupSchema<"BackupRestoreHoldList">>(`${API}/restore/holds`).catch(() => undefined) : undefined;
  return <ToastProvider><BackupList key={request ?? ""} initial={data} requestId={request} restore={restore} openHolds={holds?.length} /><ToastViewport /></ToastProvider>;
}

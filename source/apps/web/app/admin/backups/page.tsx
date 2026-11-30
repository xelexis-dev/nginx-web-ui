import { ToastProvider, ToastViewport } from "@/components/notifications/toast-provider";
import { readPageApi } from "@/lib/api-page";
import { type RestoreRecord } from "./restore-notice";
import { BackupList } from "./backup-list";
import { API, type BackupSchema } from "./backup-api";

export default async function BackupsPage({ searchParams }: { searchParams: Promise<{ request?: string }> }) {
  const [{ request }, data, { restore }] = await Promise.all([
    searchParams, readPageApi<BackupSchema<"BackupList">>(API), readPageApi<{ restore: RestoreRecord | null }>(`${API}/restore`),
  ]);
  return <ToastProvider><BackupList key={request ?? ""} initial={data} requestId={request} restore={restore} /><ToastViewport /></ToastProvider>;
}

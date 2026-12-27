import { OperationsOverview } from "@/components/operations/overview";
import { apiRead, readSession } from "@/lib/api-client";
import { API, type BackupSchema } from "../admin/backups/backup-api";
import { RestoreNotice } from "../admin/backups/restore-notice";
import { readOverview } from "@/lib/overview-read";

export const runtime = "nodejs";

export const metadata = { title: { absolute: "개요 · nginx-web-ui" } };

/**
 * 개요(Operations). 읽기는 `readOverview`(대시보드 뷰는 필수, 나머지 뷰는 보조 — 각자 실패), 그리기는
 * `OperationsOverview`(순수 표시). API 를 바꾸지 않고 이미 있는 뷰만 모은다.
 */
export default async function DashboardPage() {
  const [vm, restore] = await Promise.all([
    readOverview(),
    readSession().then(async ({ user }) => {
      if (user.role !== "admin") return null;
      const { restore } = await apiRead<BackupSchema<"BackupRestoreRecordResponse">>(`${API}/restore`);
      if (!restore || restore.acknowledgedAt) return null;
      const holds = await apiRead<BackupSchema<"BackupRestoreHoldList">>(`${API}/restore/holds`).catch(() => undefined);
      return { record: restore, openHolds: holds?.length };
    }).catch(() => null),
  ]);
  return <OperationsOverview vm={vm} notice={<RestoreNotice record={restore?.record ?? null} openHolds={restore?.openHolds} />} />;
}

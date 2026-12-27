import { readPageApi } from "@/lib/api-page";
import { API } from "../backup-api";
import { KeysPageView, type Key } from "./key-pages";

export const metadata = { title: "백업 키" };

export default async function BackupKeysPage() {
  return <KeysPageView keys={await readPageApi<Key[]>(`${API}/keys`)} />;
}

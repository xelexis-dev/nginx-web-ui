import { readPageApi } from "@/lib/api-page";
import { API } from "../backup-api";
import { KeysPageView, type Key } from "./key-pages";

export default async function BackupKeysPage() {
  return <KeysPageView keys={await readPageApi<Key[]>(`${API}/keys`)} />;
}

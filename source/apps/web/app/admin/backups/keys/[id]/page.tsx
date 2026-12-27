import { notFound } from "next/navigation";
import { apiRead } from "@/lib/api-client";
import { readPageApi } from "@/lib/api-page";
import { API, type BackupRequest, type BackupSchema } from "../../backup-api";
import { KeyDetail, type Key } from "../key-pages";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const keys = await apiRead<Key[]>(`${API}/keys`).catch(() => []);
  const key = keys.find((item) => item.id === id);
  return { title: key ? `키 ${key.id}` : "백업 키" };
}

export default async function BackupKeyPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ request?: string | string[] }> }) {
  const [{ id }, { request }] = await Promise.all([params, searchParams]);
  const keys = await readPageApi<Key[]>(`${API}/keys`);
  const item = keys.find((key) => key.id === id);
  if (!item) notFound();
  const [data, rotation] = await Promise.all([
    item.archiveCount ? readPageApi<BackupSchema<"BackupList">>(API) : null,
    typeof request === "string" && !item.savedAt
      ? apiRead<BackupRequest>(`${API}/requests/${encodeURIComponent(request)}`).catch(() => null) : null,
  ]);
  const created = rotation?.kind === "key_rotate" && rotation.result === "ok" && rotation.keyId === id;
  return <KeyDetail item={item} created={created} archive={data?.archives.find((archive) => archive.keyId === id && archive.filePresent)} />;
}

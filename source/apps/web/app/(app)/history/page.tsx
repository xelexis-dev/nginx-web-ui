import { readPageView } from "@/lib/api-page";
import type { HistoryView } from "@/lib/overview-views";
import { HistoryList } from "@/components/history/history-list";

export const runtime = "nodejs";

export const metadata = { title: "적용 이력" };

export default async function HistoryPage() {
  const { data } = await readPageView<HistoryView>("/history");
  return <HistoryList data={data} basePath="/history" />;
}

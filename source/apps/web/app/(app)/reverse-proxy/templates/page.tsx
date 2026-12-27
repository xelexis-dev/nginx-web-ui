import { readPageView } from "@/lib/api-page";
import type { ConfigPreview } from "@/lib/config-preview";
import { ServerTemplates } from "@/components/reverse-proxy/server-templates";
import { SERVER_TEMPLATES, templateFacts } from "../server-templates";

export const runtime = "nodejs";

export const metadata = { title: "템플릿 선택" };

export default async function ServerTemplatesPage() {
  const { canWrite, previews } = await readPageView<{
    canWrite: boolean;
    previews: Record<string, ConfigPreview>;
  }>("/reverse-proxy/templates");
  return (
    <ServerTemplates
      canWrite={canWrite}
      items={SERVER_TEMPLATES.map((t) => ({
        id: t.id,
        name: t.name,
        summary: t.summary,
        facts: templateFacts(t),
        preview: previews[t.id],
      }))}
    />
  );
}

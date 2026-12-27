import layout from "@/components/page-layout.module.css";
import { Banner, PageHeader } from "@repo/ui";
import type { WebhookFormat } from "@repo/presentation/webhook";
import { readPageWebhookEdit } from "@/lib/api-page";
import type { WebhookDetail } from "../../form-types";
import { WebhookForm } from "../../webhook-form";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata = { title: "Webhook 수정" };

export default async function EditWebhookPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { target, editRevision } = await readPageWebhookEdit<WebhookDetail>(
    `/api/ui/v1/admin/notifications/webhooks/${encodeURIComponent(id)}`,
  );
  const { maskedUrl, headerNames: storedHeaderNames } = target;

  return (
    <section className={layout.page}>
      <PageHeader title={<>Webhook 수정</>} description={<>{target.name}</>} />

      {target.openError ? (
        <Banner
          tone={"error"}
          title={<>{target.openError}</>}
          role="alert"
        ></Banner>
      ) : null}

      <WebhookForm
        key={target.id}
        mode="edit"
        maskedUrl={maskedUrl}
        storedHeaderNames={storedHeaderNames}
        defaults={{
          id: target.id,
          editRevision,
          name: target.name,
          enabled: target.enabled,
          format: target.format as WebhookFormat,
          events: (Array.isArray(target.events)
            ? target.events
            : []) as string[],
          bodyTemplate: target.bodyTemplate ?? "",
        }}
      />
    </section>
  );
}

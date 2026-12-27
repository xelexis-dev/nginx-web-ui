import { breadcrumbMetadata, type BreadcrumbPageProps } from "@/lib/breadcrumbs";
import type { WebhookFormat } from "@repo/presentation/webhook";
import { readPageWebhookEdit } from "@/lib/api-page";
import type { WebhookDetail } from "../form-types";
import { WebhookDetailActions } from "./detail-actions";

import { WebhookDetailView } from "../webhook-detail";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function generateMetadata(props: BreadcrumbPageProps) {
  return breadcrumbMetadata("/admin/notifications/webhooks/[id]", "Webhook", props);
}

export default async function WebhookDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { target, editRevision } = await readPageWebhookEdit<WebhookDetail>(
    `/api/ui/v1/admin/notifications/webhooks/${encodeURIComponent(id)}`,
  );
  const { maskedUrl, headerNames } = target;
  const events = (
    Array.isArray(target.events) ? target.events : []
  ) as string[];

  return (
    <WebhookDetailView
      target={target}
      maskedUrl={maskedUrl}
      headerNames={headerNames}
      events={events}
      detailActions={
        <WebhookDetailActions
          id={target.id}
          editRevision={editRevision}
          targetName={target.name}
          format={target.format as WebhookFormat}
          bodyTemplate={target.bodyTemplate}
        />
      }
    />
  );
}

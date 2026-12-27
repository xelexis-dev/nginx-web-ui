import { breadcrumbMetadata, type BreadcrumbPageProps } from "@/lib/breadcrumbs";
import { readPageApi } from "@/lib/api-page";
import type { ProviderView } from "../form-types";
import { ProviderDetailView, ProviderDetailActions } from "../provider-detail";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function generateMetadata(props: BreadcrumbPageProps) {
  return breadcrumbMetadata("/admin/oauth/[id]", "OAuth 로그인", props);
}

export default async function OAuthProviderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const provider = await readPageApi<ProviderView & { callbackUrl: string }>(
    `/api/ui/v1/admin/oauth/${encodeURIComponent(id)}`,
  );

  return (
    <ProviderDetailView
      provider={provider}
      deleteForm={<ProviderDetailActions id={provider.id} targetName={provider.name} linkedUsers={provider.linkedUsers} />}
    />
  );
}

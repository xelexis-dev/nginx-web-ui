import layout from "@/components/page-layout.module.css";
import { PageHeader } from "@repo/ui";
import type { GeneralSettingsView } from "@repo/contracts";
import { readAdminSession } from "@/lib/admin-api";
import { readPageApi } from "@/lib/api-page";
import { ProviderForm } from "../provider-form";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata = { title: "새 공급자" };

export default async function NewOAuthProviderPage() {
  await readAdminSession();
  const { publicBaseUrl } = await readPageApi<GeneralSettingsView>("/api/ui/v1/admin/settings/general");
  return (
    <section className={layout.page}>
      <PageHeader title={<>새 공급자</>} />
      <ProviderForm mode="create" appUrl={publicBaseUrl} />
    </section>
  );
}

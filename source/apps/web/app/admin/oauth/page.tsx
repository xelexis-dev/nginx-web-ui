import { readPageApi } from "@/lib/api-page";
import type { ProviderView } from "./form-types";

import { ProviderListView } from "./provider-list";
import { ProviderToggle, ProviderToggles, ToggleRefusal } from "./provider-toggle";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata = { title: "OAuth 로그인" };

export default async function OAuthProvidersPage() {
  const providers = await readPageApi<ProviderView[]>("/api/ui/v1/admin/oauth");

  return (
    <ProviderToggles>
      <ProviderListView
        providers={providers}
        refusal={<ToggleRefusal />}
        toggleForm={(p) => <ProviderToggle id={p.id} name={p.name} enabled={p.enabled} linkedUsers={p.linkedUsers} />}
      />
    </ProviderToggles>
  );
}

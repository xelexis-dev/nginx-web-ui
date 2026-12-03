import type { AccountView } from "@repo/contracts";
import { ApiRequestError, apiRead, readAuthOptions } from "@/lib/api-client";
import { AccountTabs } from "@/components/operations/account-tabs";

async function hasLinkedLoginProviders() {
  try {
    const account = await apiRead<AccountView>("/api/ui/v1/account");
    return account.logins.length > 0;
  } catch (error) {
    if (!(error instanceof ApiRequestError) || error.code !== "two_factor_required") throw error;
    // The 2FA enrollment and verification pages must work before proof.
    return (await readAuthOptions()).providers.length > 0;
  }
}

export default async function AccountTabsSlot({
  params,
}: {
  params: Promise<{ path: string[] }>;
}) {
  const { path } = await params;
  if (path[0] !== "account") return null;
  return (
    <AccountTabs
      currentPath={`/${path.join("/")}`}
      hasProviders={await hasLinkedLoginProviders()}
    />
  );
}

import type { AccountView } from "@repo/contracts";
import { readSession } from "@/lib/api-client";
import { readPageApi } from "@/lib/api-page";
import { AccountOverview } from "./account-overview";

export const runtime = "nodejs";

export const metadata = { title: "계정" };

export default async function AccountPage() {
  const account = await readPageApi<AccountView>("/api/ui/v1/account");
  const session = await readSession();
  return <AccountOverview account={account} role={session.user.role} />;
}

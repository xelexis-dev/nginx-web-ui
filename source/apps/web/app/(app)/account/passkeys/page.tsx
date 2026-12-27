import { readSession } from "@/lib/api-client";
import { readPageApi } from "@/lib/api-page";
import { passkeyListView, type PasskeyList } from "@/lib/passkey-api";
import { AccountPasskeys } from "@/components/passkeys/passkey-list";

export const metadata = { title: "패스키" };

export default async function PasskeysPage({
  searchParams,
}: {
  searchParams: Promise<{ removed?: string }>;
}) {
  const data = passkeyListView(await readPageApi<PasskeyList>("/api/ui/v1/account/passkeys"));
  const session = await readSession();
  return <AccountPasskeys data={data} role={session.user.role} removed={(await searchParams).removed === "1"} />;
}

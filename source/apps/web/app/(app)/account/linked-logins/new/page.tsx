import { redirect } from "next/navigation";
import type { AccountView } from "@repo/contracts";
import { PageHeader } from "@repo/ui";
import layout from "@/components/page-layout.module.css";
import { readPageApi } from "@/lib/api-page";
import { LinkLoginForm } from "./link-login-form";

export const runtime = "nodejs";

export const metadata = { title: "로그인 연결" };

export default async function NewLinkedLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ provider?: string | string[] }>;
}) {
  const { provider } = await searchParams;
  const account = await readPageApi<AccountView>("/api/ui/v1/account");
  const options = account.logins
    .filter((row) => row.linkedAt === null)
    .map((row) => ({ value: row.providerId, label: row.name }));
  const first = options[0];
  if (!first) redirect("/account/linked-logins");
  const selected = options.find((option) => option.value === provider) ?? first;

  return (
    <section className={layout.page}>
      <PageHeader title="로그인 연결" />
      <LinkLoginForm options={options} defaultProvider={selected.value} hasPassword={account.hasPassword} />
    </section>
  );
}

import { redirect } from "next/navigation";
import type { AccountView } from "@repo/contracts";
import { Banner, PageHeader } from "@repo/ui";
import layout from "@/components/page-layout.module.css";
import { readPageApi } from "@/lib/api-page";
import { LinkedLogins } from "../linked-logins";
import { LAST_LOGIN_METHOD } from "../linked-logins-copy";

const errorMessages = {
  "last-method": `${LAST_LOGIN_METHOD} 먼저 다른 방법을 추가하세요.`,
  "link-failed": "외부 로그인을 연결하지 못했습니다. 다시 시도하세요.",
  "already-linked": "이 외부 계정은 이미 다른 계정에 연결되어 있습니다.",
};

export default async function LinkedLoginsPage({
  searchParams,
}: {
  searchParams: Promise<{ linked?: string; unlinked?: string; error?: string }>;
}) {
  const { linked, unlinked, error } = await searchParams;
  const account = await readPageApi<AccountView>("/api/ui/v1/account");
  if (!account.logins.length) redirect("/account");
  const success = linked === "1" ? "외부 로그인을 연결했습니다."
    : unlinked === "1" ? "외부 로그인 연결을 해제했습니다." : undefined;
  const failure = error === "last-method" || error === "link-failed" || error === "already-linked"
    ? errorMessages[error] : undefined;

  return (
    <section className={layout.page}>
      <PageHeader title="연결된 로그인" />
      {success ? <Banner tone="success" title={success} /> : failure ? <Banner tone="error" title={failure} /> : null}
      <LinkedLogins
        rows={account.logins.map((row) => ({
          ...row,
          linkedAt: row.linkedAt ? new Date(row.linkedAt) : null,
        }))}
        hasPassword={account.hasPassword}
      />
    </section>
  );
}

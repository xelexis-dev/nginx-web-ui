import layout from "@/components/page-layout.module.css";
import { Banner, FormStack, PageHeader } from "@repo/ui";
import type { SmtpView } from "@repo/contracts";
import { readPageApi } from "@/lib/api-page";
import { SmtpForm } from "./smtp-form";

// The API authorizes the current administrator before returning safe settings.
export const runtime = "nodejs";
// Reads live API state on every request; must not be prerendered at build time.
export const dynamic = "force-dynamic";

export const metadata = { title: "SMTP 설정" };

export default async function SmtpPage() {
  const view = await readPageApi<SmtpView>("/api/ui/v1/admin/settings/smtp");

  return (
    <section className={layout.page}>
      <PageHeader
        title={<>SMTP 설정</>}
      />
      {view.readiness.reason === "password-unreadable" ? (
        <Banner
          tone={"error"}
          title={<>{view.readiness.message}</>}
          role="alert"
        ></Banner>
      ) : null}
      <FormStack>
        <SmtpForm
          // 비밀번호는 내려보내지 않는다 — 저장 여부만 알려주고, 폼은 "유지/변경/삭제"만 다룬다.
          hasStoredPassword={view.hasStoredPassword}
          defaults={view.config}
        />
      </FormStack>
    </section>
  );
}

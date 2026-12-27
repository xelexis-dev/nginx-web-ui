import layout from "@/components/page-layout.module.css";
import { PageHeader } from "@repo/ui";
import type { CertificateNewView } from "@repo/contracts";
import { CertificateForm } from "@/components/certificates/certificate-form";
import { RefusedView } from "@/components/refused-view";
import { readRefusableView } from "@/lib/api-page";
export const runtime = "nodejs";

export const metadata = { title: "새 인증서" };

export default async function NewCertificatePage() {
  const view =
    await readRefusableView<CertificateNewView>("/certificates/new");
  if (!view) return <RefusedView />;
  const { defaultEmail } = view;
  return (
    <section className={layout.page}>
      <PageHeader title={<>새 인증서</>} />
      <div>
        <CertificateForm
          action={{ id: "certificates.createCertificate", args: [] }}
          defaultEmail={defaultEmail}
          cancelHref="/certificates"
        />
      </div>
    </section>
  );
}

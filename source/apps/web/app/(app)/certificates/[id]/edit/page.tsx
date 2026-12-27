import layout from "@/components/page-layout.module.css";
import { PageHeader } from "@repo/ui";
import type { CertificateEditView } from "@repo/contracts";
import { redirect } from "next/navigation";
import { RefusedView } from "@/components/refused-view";
import { readRefusableView } from "@/lib/api-page";
import { CertificateEditForm } from "@/components/certificates/certificate-edit-form";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata = { title: "인증서 수정" };

/**
 * 인증서 설정 수정. 인증서 ID를 유지하므로 연결된 reverse-proxy 서버가 끊기지
 * 않는다 — 예전처럼 삭제 → 재발급 → 재연결 할 필요가 없다.
 */
export default async function EditCertificatePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const view = await readRefusableView<CertificateEditView>(
    `/certificates/${id}/edit`,
  );
  if (!view) return <RefusedView />;
  if ("redirectTo" in view) redirect(view.redirectTo);
  return (
    <section className={layout.page}>
      <PageHeader
        title={<>인증서 수정</>}
        description={view.defaults.alias || view.defaults.domains[0]}
      />
      <CertificateEditForm
        action={{ id: "certificates.updateCertificate", args: [] }}
        id={id}
        cancelHref={`/certificates/${id}`}
        hasStoredToken={view.hasStoredToken}
        defaults={view.defaults}
      />
    </section>
  );
}

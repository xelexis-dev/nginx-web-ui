import layout from "@/components/page-layout.module.css";
import { PageHeader } from "@repo/ui";
import type { CertificateDetailView } from "@repo/contracts";
import { RefusedView } from "@/components/refused-view";
import { readPageView, readRefusableView } from "@/lib/api-page";
import { ImportForm } from "@/components/certificates/import-form";

// 로컬 인증서 교체(수동 PEM 덮어쓰기). 폼 본문은
// components/certificates/import-form.tsx — 노드 화면
// (`(node)/nodes/[id]/certificates/[cid]/replace`)과 같은 컴포넌트를 쓴다.
//
// **이 화면은 현재 PEM 을 보여주지 않는다** — 추출 전에도 그랬다. 폼의 두
// textarea 는 언제나 빈 값으로 시작한다(`ImportForm` 의 `useState("")`), 그리고
// 이 페이지가 읽는 DB 행은 `source` 확인에만 쓰인다. 그래서 노드 교체 화면과
// **보이는 것이 정확히 같다** — 계약(`certificateView`)이 `certPem`/`keyPem` 을
// 빼는 것이 이 화면에서는 아무것도 가리지 않는다.
export const runtime = "nodejs";

export const metadata = { title: "인증서 교체" };

export default async function ReplaceCertificatePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  // The second read names the certificate here and in the crumb (cached for the request).
  const [allowed, { data }] = await Promise.all([
    readRefusableView(`/certificates/${id}/replace`),
    readPageView<CertificateDetailView>(`/certificates/${id}`),
  ]);
  if (!allowed) return <RefusedView />;
  return (
    <section className={layout.page}>
      <PageHeader
        title={<>인증서 교체</>}
        description={data.alias ?? data.domains.primary}
      />
      <ImportForm
        info={<>연결된 서버에 바로 적용됩니다.</>}
        action={{ id: "certificates.replaceCertificate", args: [] }}
        certId={id}
        cancelHref={`/certificates/${id}`}
      />
    </section>
  );
}

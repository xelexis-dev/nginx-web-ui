import layout from "@/components/page-layout.module.css";
import { PageHeader } from "@repo/ui";
import { ImportForm } from "@/components/certificates/import-form";
import { RefusedView } from "@/components/refused-view";
import { readRefusableView } from "@/lib/api-page";

// 로컬 인증서 가져오기(수동 PEM 등록). 폼 본문은
// components/certificates/import-form.tsx — 노드 화면
// (`(node)/nodes/[id]/certificates/import`)과 같은 컴포넌트를 쓴다.
//
// **액션과 취소 경로를 명시한다.** 추출 전에는 폼이 `importCertificate` 를
// 기본값으로 들고 있었지만, 공유 컴포넌트는 라우트 그룹의 TS 를 가져오지 않는다
// (`certificate-list.tsx` 헤더의 불변식) — 화면이 넘긴다. 값은 추출 전과 같다.
export const runtime = "nodejs";

export const metadata = { title: "인증서 가져오기" };

export default async function ImportCertificatePage() {
  if (!(await readRefusableView("/certificates/import"))) return <RefusedView />;
  return (
    <section className={layout.page}>
      <PageHeader title={<>인증서 가져오기</>} />
      <ImportForm
        action={{ id: "certificates.importCertificate", args: [] }}
        cancelHref="/certificates"
      />
    </section>
  );
}

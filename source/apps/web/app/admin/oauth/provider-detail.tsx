import Link from "next/link";
import type { ReactNode } from "react";
import layout from "@/components/page-layout.module.css";
import {
  Facts,
  CodePane,
  Surface,
  StatusBadge,
  PageHeader,
  Icon,
  linkClassName,
} from "@repo/ui";
import type { ProviderView } from "./form-types";

import styles from "./oauth.module.css";

export function ProviderDetailView({
  provider,
  deleteForm,
}: {
  provider: ProviderView & { callbackUrl: string };
  deleteForm: ReactNode;
}) {
  return (
    <section className={layout.page}>
      <PageHeader
        title={<>{provider.name}</>}
        description={<>{provider.id}</>}
        status={
          <StatusBadge tone={provider.enabled ? "success" : "neutral"}>
            {provider.enabled ? "사용" : "사용 안 함"}
          </StatusBadge>
        }
        eyebrow={
          <Link
            href="/admin/oauth"
            className={linkClassName({ variant: "back" })}
          >
            <Icon name="arrowLeft" size={14} />
            OAuth 공급자 목록
          </Link>
        }
        actions={deleteForm}
      />

      <Surface title={<>설정</>} as="section">
        <Facts
          columns={2}
          items={[
            { term: <>로그인 서버 주소</>, value: <>{provider.issuer}</> },
            { term: <>클라이언트 ID</>, value: <>{provider.clientId}</> },
            {
              term: <>클라이언트 비밀키</>,
              value: (
                <span className={styles.secretValue}>
                  저장됨
                </span>
              ),
            },
            { term: <>scope</>, value: <>{provider.scope}</> },
            {
              term: <>상태</>,
              value: (
                <>
                  <StatusBadge
                    tone={provider.enabled ? "success" : "neutral"}
                    size="sm"
                  >
                    {provider.enabled ? "사용" : "사용 안 함"}
                  </StatusBadge>
                </>
              ),
            },
            { term: <>연동된 사용자</>, value: <>{provider.linkedUsers}명</> },
          ]}
        />
      </Surface>

      <Surface as="section">
        <CodePane
          title="공급자 쪽에 등록할 콜백 주소"
          code={provider.callbackUrl}
          description={provider.callbackUrl.startsWith("http")
            ? undefined
            : "공개 주소가 없어 경로만 보입니다. 「사이트 설정 › 일반」에서 공개 주소를 채우세요."}
        />
      </Surface>

      {provider.linkedUsers > 0 && (
        <Surface title="삭제" as="section">
          <p className={styles.pageNote}>삭제하면 이 공급자로만 로그인하던 사람은 로그인할 수 없습니다.</p>
        </Surface>
      )}
    </section>
  );
}

export { ProviderDetailActions } from "./provider-detail-actions";

import { Time } from "@/components/time/time";
import Link from "next/link";
import {
  Banner,
  Facts,
  Icon,
  PageHeader,
  Surface,
  StatusBadge,
  buttonClassName,
  linkClassName,
} from "@repo/ui";
import { passkeyRowView, type PasskeyDetail } from "@/lib/passkey-api";
import { RemovePasskeyButton } from "@/components/passkeys/remove-passkey-dialog";
import layout from "@/components/page-layout.module.css";

export function PasskeyDetailView({
  data,
  query = {},
}: {
  data: PasskeyDetail;
  query?: { added?: string; renamed?: string };
}) {
  const row = passkeyRowView(data.passkey);
  const id = row.id;
  return (
    <section className={layout.page}>
      <PageHeader
        title={row.name}
        status={
          <StatusBadge tone={row.unavailableHere ? "neutral" : "success"}>
            {row.unavailableHere
              ? "이 주소에서 사용 불가"
              : "이 주소에서 사용 가능"}
          </StatusBadge>
        }
        eyebrow={
          <Link href="/account/passkeys" className={linkClassName({ variant: "back" })}>
            <Icon name="arrowLeft" size={14} />
            패스키 목록
          </Link>
        }
        actions={
          <>
            {data.canRemove ? (
              <RemovePasskeyButton id={id} name={row.name} />
            ) : null}
            <Link
              href={`/account/passkeys/${encodeURIComponent(id)}/edit`}
              className={buttonClassName({ variant: "secondary" })}
            >
              이름 변경
            </Link>
          </>
        }
      />
      {query.added === "1" ? (
        <Banner tone="success" title="패스키를 등록했습니다." />
      ) : query.renamed === "1" ? (
        <Banner tone="success" title="이름을 변경했습니다." />
      ) : null}
      <Surface title="패스키 정보">
        <Facts
          columns={2}
          items={[
            {
              term: "주소",
              value: row.address,
              note: row.unavailableHere ? (
                <>
                  <StatusBadge tone="neutral" size="sm">
                    이 주소에서 사용 불가
                  </StatusBadge>
                  {data.currentOrigin
                    ? `이 주소(${new URL(data.currentOrigin).host})에서는 쓸 수 없습니다.`
                    : "이 접속에서는 쓸 수 없습니다."}
                </>
              ) : undefined,
            },
            {
              term: "보관 방식",
              value: row.backupEligible ? "동기화 가능" : "이 기기 전용",
            },
            {
              term: "백업 상태",
              value: (
                <StatusBadge
                  tone={
                    row.backupEligible && row.backupState
                      ? "success"
                      : "neutral"
                  }
                >
                  {row.backupEligible
                    ? row.backupState
                      ? "백업됨"
                      : "아직 백업되지 않음"
                    : "백업할 수 없음"}
                </StatusBadge>
              ),
            },
            { term: "등록한 때", value: <Time value={row.createdAt} precision="minutes" /> },
            { term: "최근 사용", value: row.lastUsedAt ? <Time value={row.lastUsedAt} precision="minutes" /> : "—" },
            // Removal asks for the password of the one who removes, and such an account cannot set one.
            ...(data.canRemove
              ? []
              : [{ term: "삭제", value: "외부 로그인 전용 계정은 패스키를 삭제할 수 없습니다. 비밀번호를 사용하는 관리자에게 요청하세요.", wide: true }]),
          ]}
        />
      </Surface>
    </section>
  );
}

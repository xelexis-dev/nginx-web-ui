import Link from "next/link";
import { Banner, Icon, PageHeader, buttonClassName } from "@repo/ui";
import { PasskeyAvailabilityNotice } from "@/components/passkeys/passkey-availability-notice";
import { type PasskeyListView } from "@/lib/passkey-api";
import { RegisterPasskeyForm } from "@/components/passkeys/passkey-forms";
import layout from "@/components/page-layout.module.css";

export function NewPasskeyView({
  data,
  role = "viewer",
}: {
  data: PasskeyListView;
  role?: string;
}) {
  const blocked =
    !data.hasPassword ||
    data.passkeys.length >= 10 ||
    !data.availability.available;
  return (
    <section className={layout.page}>
      <PageHeader title="패스키 등록" />
      {blocked ? (
        <div className={layout.page}>
          {!data.hasPassword ? (
            <Banner
              tone="info"
              title="외부 로그인만 쓰는 계정은 패스키를 등록할 수 없습니다."
            />
          ) : data.passkeys.length >= 10 ? (
            <Banner
              tone="info"
              title="패스키는 10개까지 등록할 수 있습니다. 사용하지 않는 패스키를 삭제하세요."
            />
          ) : (
            <PasskeyAvailabilityNotice
              reason={data.availability.reason}
              role={role}
            />
          )}
          <div>
            <Link
              href="/account/passkeys"
              className={buttonClassName({ variant: "secondary" })}
            >
              <Icon name="arrowLeft" />
              패스키 목록
            </Link>
          </div>
        </div>
      ) : (
        <RegisterPasskeyForm data={data} />
      )}
    </section>
  );
}

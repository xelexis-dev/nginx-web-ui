import layout from "@/components/page-layout.module.css";
import Link from "next/link";
import {
  PageHeader,
  SettingRow,
  SettingRows,
  Surface,
  buttonClassName,
} from "@repo/ui";

/** The account's available operations; the API still authorizes every action. */
export function TwoFactorManagement({ hasPassword }: { hasPassword: boolean }) {
  return (
    <section className={layout.page}>
      <PageHeader title="2단계 인증" />
      {/* One settings group: an untitled Surface; the page title names the group. */}
      <Surface>
      <SettingRows>
        <SettingRow
          label="백업 코드"
          action={
            <Link
              href="/account/2fa/backup-codes/new"
              className={buttonClassName({
                variant: "secondary",
                size: "sm",
              })}
            >
              백업 코드 재발급
            </Link>
          }
        />
        <SettingRow
          label="2단계 인증 해제"
          wideDetail
          detail={hasPassword ? undefined : "관리자에게 2단계 인증 초기화를 요청하세요."}
          action={
            hasPassword ? (
              <Link
                href="/account/2fa/disable"
                className={buttonClassName({
                  variant: "dangerOutline",
                  size: "sm",
                })}
              >
                2단계 인증 해제
              </Link>
            ) : undefined
          }
        />
      </SettingRows>
      </Surface>
    </section>
  );
}

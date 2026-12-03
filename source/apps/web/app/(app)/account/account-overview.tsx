import layout from "@/components/page-layout.module.css";
import {
  PageHeader,
  SettingRow,
  SettingRows,
  StatusBadge,
  Surface,
  buttonClassName,
} from "@repo/ui";
import Link from "next/link";
import type { AccountView } from "@repo/contracts";
import { RoleBadge } from "@/components/role-badge";
import styles from "./account-pages.module.css";

export function AccountOverview({
  account,
  role = "viewer",
}: {
  account: AccountView;
  role?: "admin" | "editor" | "viewer";
}) {
  return (
    <div className={layout.page}>
      <PageHeader
        title="계정"
        descriptionVariant="meta"
        description={
          <span className={styles.accountMeta}>
            <strong>{account.email}</strong>
            <RoleBadge role={role} />
            {!account.hasPassword ? (
              <StatusBadge tone="neutral" size="sm" dot={false}>
                외부 로그인 전용
              </StatusBadge>
            ) : null}
          </span>
        }
      />
      <Surface title="비밀번호와 2단계 인증">
        <SettingRows>
          <SettingRow
            label="비밀번호"
            status={
              <StatusBadge tone={account.hasPassword ? "success" : "neutral"}>
                {account.hasPassword ? "설정됨" : "없음"}
              </StatusBadge>
            }
            action={
              account.hasPassword ? (
                <Link
                  href="/account/password"
                  className={buttonClassName({
                    variant: "secondary",
                    size: "sm",
                  })}
                >
                  비밀번호 변경
                </Link>
              ) : undefined
            }
          />
          <SettingRow
            label="2단계 인증"
            status={
              <StatusBadge tone={account.totpEnabled ? "success" : "neutral"}>
                {account.totpEnabled ? "켜짐" : "설정 안 됨"}
              </StatusBadge>
            }
            action={
              <Link
                href="/account/2fa"
                aria-label={
                  account.totpEnabled ? "2단계 인증 관리" : "2단계 인증 설정"
                }
                className={buttonClassName({
                  variant: "secondary",
                  size: "sm",
                })}
              >
                {account.totpEnabled ? "관리" : "설정"}
              </Link>
            }
          />
        </SettingRows>
      </Surface>
    </div>
  );
}

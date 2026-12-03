import { SectionNav } from "@repo/ui";
import Link from "next/link";
import styles from "./operations-shell.module.css";

function accountTabItems(hasProviders: boolean) {
  return [
    { href: "/account", label: "계정" },
    { href: "/account/passkeys", label: "패스키" },
    ...(hasProviders ? [{ href: "/account/linked-logins", label: "연결된 로그인" }] : []),
    { href: "/account/tokens", label: "액세스 토큰" },
  ];
}

export function AccountTabs({
  currentPath,
  hasProviders,
}: {
  currentPath: string;
  hasProviders: boolean;
}) {
  return (
    <div className={styles.shellColumn}>
      <SectionNav
        items={accountTabItems(hasProviders)}
        currentPath={currentPath}
        variant="tabs"
        label="계정 설정"
        renderLink={(link) => <Link {...link} />}
      />
    </div>
  );
}

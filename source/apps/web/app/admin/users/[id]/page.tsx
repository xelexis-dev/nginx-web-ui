import { breadcrumbMetadata, type BreadcrumbPageProps } from "@/lib/breadcrumbs";
import { readPageApi } from "@/lib/api-page";
import { readAdminSession, type AdminUserView } from "@/lib/admin-api";
import { userTarget } from "@/lib/user-name";
import { UserDetailActions } from "./detail-actions";

import { AdminTwoFactor, AdminUserResultNotice } from "../admin-two-factor";
import { adminPasskeyRemovedMessage } from "@/components/passkeys/admin-passkey-removed-message";
import { AdminPasskeys } from "@/components/passkeys/admin-passkeys";
import { passkeyListView, type PasskeyList } from "@/lib/passkey-api";
import { UserDetailView } from "../user-detail";
export const runtime = "nodejs";

export function generateMetadata(props: BreadcrumbPageProps) {
  return breadcrumbMetadata("/admin/users/[id]", "사용자", props);
}

export default async function UserDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ passkeysRemoved?: string; twoFactorReset?: string }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const session = await readAdminSession();

  const user = await readPageApi<AdminUserView>(
    `/api/ui/v1/admin/users/${encodeURIComponent(id)}`,
  );

  const passkeys = passkeyListView(
    await readPageApi<PasskeyList>(
      `/api/ui/v1/admin/users/${encodeURIComponent(id)}/passkeys`,
    ),
  );
  const isSelf = user.id === session.user.id;
  const target = userTarget(user);
  const resultMessage = [
    query?.twoFactorReset === "1"
      ? "2단계 인증을 초기화했습니다. 인증 앱 등록, 백업 코드와 패스키를 삭제하고 사용자의 로그인을 종료했습니다."
      : null,
    query?.passkeysRemoved === "1" ? adminPasskeyRemovedMessage(isSelf) : null,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <UserDetailView
      user={user}
      isSelf={isSelf}
      result={
        resultMessage ? <AdminUserResultNotice message={resultMessage} /> : null
      }
      twoFactor={
        <AdminTwoFactor
          user={user}
          isSelf={isSelf}
          canReset={passkeys.canRemove}
          passkeyCount={passkeys.passkeys.length}
        />
      }
      passkeys={
        <AdminPasskeys
          data={passkeys}
          isSelf={isSelf}
          userId={id}
          email={target}
        />
      }
      detailActions={
        <UserDetailActions
          id={user.id}
          targetName={target}
          isSelf={isSelf}
          enabled={user.enabled}
        />
      }
    />
  );
}

import { readPageApi } from "@/lib/api-page";
import type { SecretHealth } from "@repo/contracts";
import type { SecretRow } from "./secrets-health";
import { SecretsHealthView } from "./secrets-health";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata = { title: "저장된 비밀값" };

export default async function SecretsHealthPage() {
  const details = {
    oauth: {
      group: "OAuth 로그인",
      recovery:
        "공급자 수정 화면에서 클라이언트 비밀키를 다시 입력하세요.",
    },
    certificate: {
      group: "인증서",
      recovery: "인증서를 다시 발급하거나, 보관하던 개인키로 다시 가져오세요.",
    },
    acme: {
      group: "ACME 계정",
      recovery: "계정 키를 복구할 수 없으면 ACME 계정을 다시 만들어야 합니다.",
    },
    smtp: {
      group: "메일(SMTP)",
      recovery: "SMTP 설정에서 비밀번호를 다시 입력하세요.",
    },
    webhook: {
      group: "Webhook",
      recovery: "Webhook 주소와 추가 헤더를 다시 입력하세요.",
    },
    node: {
      group: "노드 토큰",
      recovery: "노드를 다시 연결하세요.",
    },
    cloudflare: {
      group: "Cloudflare 토큰",
      recovery: "인증서 수정 화면에서 Cloudflare 토큰을 다시 입력하세요.",
    },
    "backup-key": {
      group: "백업 키",
      recovery: "현재 키에 문제가 있으면 백업 화면에서 새 키를 만드세요. 기존 백업을 복원하려면 내보낸 키가 필요합니다.",
    },
    totp: {
      group: "2단계 인증",
      recovery: "관리자가 2단계 인증을 해제한 뒤 다시 설정하세요.",
    },
  };
  const status = await readPageApi<SecretHealth[]>("/api/ui/v1/admin/secrets");
  const rows: SecretRow[] = status.map((row) => ({
    ...details[row.kind],
    label: row.label,
    state: row.state,
    href: row.href ?? undefined,
  }));
  const broken = rows.filter((r) => r.state === "sealed-broken");
  const plaintext = rows.filter((r) => r.state === "plaintext");

  return (
    <SecretsHealthView rows={rows} broken={broken} plaintext={plaintext} />
  );
}

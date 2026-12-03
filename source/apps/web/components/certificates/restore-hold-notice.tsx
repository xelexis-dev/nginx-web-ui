import { Banner } from "@repo/ui";
import type { CertificateDetailVM } from "./certificate-vm";
import type { RestoreHold } from "./restore-hold-actions";

export function RestoreHoldNotice({ holds, data }: {
  holds: RestoreHold[];
  data: CertificateDetailVM;
}) {
  const issued = data.status === "issued";
  const renew = holds.some((hold) => hold.mode === "renew" || (issued && hold.kind === "manual_dns"));
  const operation = renew ? "갱신" : holds.some((hold) => hold.step === "cleanup") && issued ? "정리" : "발급";
  const automated = data.challengeType === "http-01" || data.dnsProvider === "cloudflare";
  return <Banner tone="warning" title={`백업에서 복원할 때 진행 중이던 ${operation}이라 멈춰 두었습니다`}>
    {issued
      ? automated
        ? "자동 갱신이 멈춰 있습니다. 「보류 풀기」나 「지금 갱신」을 누르세요."
        : "「보류 풀기」나 「지금 갱신」을 누르세요."
      : "「새로 발급」으로 다시 발급하세요."}
  </Banner>;
}

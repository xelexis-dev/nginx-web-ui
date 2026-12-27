import { Banner } from "@repo/ui";
import type { CertificateDetailVM } from "./certificate-vm";
import type { HoldView } from "./restore-hold-labels";

export function RestoreHoldNotice({ holds, review, data }: {
  holds: HoldView[];
  /** The reader can clear the hold here. Everybody else is told who can. */
  review: boolean;
  data: CertificateDetailVM;
}) {
  const issued = data.status === "issued";
  const renew = holds.some((hold) => hold.mode === "renew" || (issued && hold.kind === "manual_dns"));
  // With its particle: 「정리」 ends in a vowel, the other two do not.
  const operation = renew ? "갱신이라" : holds.some((hold) => hold.step === "cleanup") && issued ? "정리라" : "발급이라";
  const automated = data.challengeType === "http-01" || data.dnsProvider === "cloudflare";
  return <Banner tone="warning" title={`백업에서 복원할 때 진행 중이던 ${operation} 멈춰 두었습니다`}>
    {!review
      ? "관리자의 검토가 필요합니다."
      : issued
        ? automated
          ? "자동 갱신이 멈춰 있습니다. 「보류 풀기」나 「지금 갱신」을 누르세요."
          : "「보류 풀기」나 「지금 갱신」을 누르세요."
        : "「새로 발급」으로 다시 발급하세요."}
  </Banner>;
}

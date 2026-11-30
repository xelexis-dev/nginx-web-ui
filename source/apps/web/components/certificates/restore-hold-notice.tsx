import styles from "@/app/(app)/certificates/certificates.module.css";
import { Banner } from "@repo/ui";
import { HistoryTime } from "@/components/history/history-time";
import type { RestoreRecord } from "@/app/admin/backups/restore-notice";
import type { CertificateDetailVM } from "./certificate-vm";
import type { RestoreHold } from "./restore-hold-actions";

export function RestoreHoldNotice({ holds, data, record }: {
  holds: RestoreHold[];
  data: CertificateDetailVM;
  record: RestoreRecord | null;
}) {
  const issued = data.status === "issued";
  const renew = holds.some((hold) => hold.mode === "renew" || (issued && hold.kind === "manual_dns"));
  const operation = renew ? "갱신" : holds.some((hold) => hold.step === "cleanup") && issued ? "정리" : "발급";
  const awaitingTxt = holds.some((hold) => hold.step === "awaiting-dns");
  const automated = data.challengeType === "http-01" || data.dnsProvider === "cloudflare";
  const txtNames = [...new Set(holds.flatMap((hold) => hold.txtNames))];
  return <Banner tone="warning" title={`백업에서 복원할 때 진행 중이던 ${operation}이라 멈춰 두었습니다`}>
    {issued ? <>
      {data.expiresAt && <>지금 인증서는 <HistoryTime iso={data.expiresAt.toISOString()} precision="calendar" />까지 유효합니다.{" "}</>}
      예전 {operation} 주문은 다시 보내지 않았습니다.{" "}
      {txtNames.length > 0 && <>{data.dnsProvider === "cloudflare" && "Cloudflare에 "}남았을 수 있는 예전 TXT 레코드(<code className={styles.restoreTxt}>{txtNames.join(", ")}</code>)도 지우지 않았습니다.{" "}</>}
      {automated ? "「보류 풀기」나 「지금 갱신」을 누르기 전까지 이 인증서의 자동 갱신은 멈춰 있습니다."
        : "「보류 풀기」로 원래의 수동 갱신으로 돌아가거나, 「지금 갱신」으로 새 주문을 시작하세요."}
    </> : <>
      백업 시각{record && <>(<HistoryTime iso={record.archiveCreatedAt} />)</>}에 {awaitingTxt ? "DNS TXT 확인을 기다리던" : "진행 중이던"} 주문입니다.{" "}
      예전 주문과 TXT 값은 다시 쓰지 않습니다. 「새로 발급」을 누르면 지금 설정으로 새 주문을 만들고
      {data.challengeType === "dns-01" && !automated ? " 새 TXT 값을 알려 줍니다. " : " 다시 발급합니다. "}
      {txtNames.length > 0 && <>예전 TXT 이름 <code className={styles.restoreTxt}>{txtNames.join(", ")}</code>은 자동으로 정리하지 않으니, DNS에 넣어 두었다면 직접 지우세요.</>}
    </>}
  </Banner>;
}

import Link from "next/link";
import {
  Banner, CodePane, Facts, Icon, PageHeader, StatusBadge, Surface, linkClassName,
  buttonClassName,
} from "@repo/ui";
import { HistoryTime } from "@/components/history/history-time";
import layout from "@/components/page-layout.module.css";
import styles from "./backup.module.css";
import { BACKUPS, KIND, backupReason, backupSize, protectionReason, type BackupSchema } from "./backup-api";

export function Back({ href = BACKUPS, children = "백업" }: { href?: string; children?: string }) {
  return <Link className={linkClassName({ variant: "back" })} href={href}><Icon name="arrowLeft" size={14} />{children}</Link>;
}

export function ArchiveStatus({ result, size = "sm" }: { result: string; size?: "sm" | "md" }) {
  if (result === "verified") return <StatusBadge tone="success" size={size}>확인됨</StatusBadge>;
  if (result === "running") return <StatusBadge tone="info" size={size}>만드는 중</StatusBadge>;
  if (result === "waiting") return <StatusBadge tone="info" size={size}>대기 중</StatusBadge>;
  return <StatusBadge tone="error" size={size}>실패</StatusBadge>;
}

export function KeyStatus({ keyInfo, archiveCount }: { keyInfo: BackupSchema<"BackupKey">; archiveCount: number }) {
  if (keyInfo.savedAt) return <StatusBadge tone="success" size="sm">내보냄</StatusBadge>;
  if (keyInfo.shownAt) return <StatusBadge tone="warning" size="sm">보여 줬지만 저장 확인 안 됨</StatusBadge>;
  return <StatusBadge tone={archiveCount > 0 ? "warning" : "neutral"} size="sm">내보내지 않음</StatusBadge>;
}

const SECRET_LABEL: ReadonlyMap<string, string> = new Map([
  ["acme_accounts.account_key_pem", "ACME 계정 키"],
  ["backup_keys.sealed_key", "백업 키"],
  ["certificate_jobs.payload_enc", "인증서 작업에 저장된 비밀값"],
  ["certificates.dns_order", "DNS 인증서 주문 키"],
  ["certificates.dns_provider_token_enc", "DNS 인증서의 Cloudflare API 토큰"],
  ["certificates.key_pem", "인증서 개인 키"],
  ["nodes.token_enc", "노드 연결 토큰"],
  ["oauth_providers.client_secret_enc", "OAuth 클라이언트 비밀값"],
  ["smtp_settings.password_enc", "알림 메일의 SMTP 비밀번호"],
  ["users.totp_secret", "인증 앱 비밀값"],
  ["webhook_targets.headers_enc", "Webhook 인증 헤더"],
  ["webhook_targets.url_enc", "Webhook 주소"],
]);

export function ArchiveDetail({ archive }: { archive: BackupSchema<"BackupArchiveDetail"> }) {
  const { id, label, fileName, keyId, protection, details, verifiedAt, retryAt, result } = archive;
  const kept = protectionReason(protection);
  const broken = Object.entries(details?.sealedBrokenCounts ?? {}).filter(([, count]) => count > 0);
  const brokenCount = broken.reduce((sum, [, count]) => sum + count, 0);
  const downloadable = archive.filePresent && fileName && result === "verified";
  const missingFile = archive.historical && !archive.filePresent;
  const failed = result !== "verified" && result !== "running";
  return (
    <section className={layout.page}>
      <PageHeader eyebrow={<Back>백업 목록</Back>} title={<><HistoryTime iso={archive.createdAt} /> {KIND[archive.kind]} 백업</>}
        status={<ArchiveStatus result={result} size="md" />} description={fileName}
        actions={downloadable && <>
          <Link className={buttonClassName({ variant: "primary" })} href={`${BACKUPS}/${id}/download`}><Icon name="download" />내려받기</Link>
          {!protection && <Link className={buttonClassName({ variant: "dangerOutline" })} href={`${BACKUPS}/${id}/delete`}>삭제</Link>}
        </>} />
      {missingFile && <Banner tone="info" title="복원 전 서버에서 만든 백업 기록입니다. 이 서버의 저장 위치에 파일이 없어 내려받을 수 없습니다." />}
      {broken.length > 0 && <Banner tone="warning" title={`백업할 때 이미 열 수 없던 비밀값 ${brokenCount}개가 함께 저장됐습니다`}
        action={<Link className={buttonClassName({ variant: "secondary", size: "sm" })} href="/admin/secrets">저장된 비밀값</Link>}>
        {broken.map(([name, count]) => `${SECRET_LABEL.get(name) ?? "기타 저장된 비밀값"} ${count}개`).join(", ")}입니다.
        복원해도 이 값은 열 수 없는 그대로입니다. 「저장된 비밀값」에서 값을 다시 입력하면 다음 백업부터 정상으로 저장됩니다.
      </Banner>}
      {failed ? <Surface title="실행 정보">
        <Facts columns={2} items={[
          { term: "종류", value: <>{KIND[archive.kind]}{label && <span className={styles.factQualifier}>{label}</span>}</> },
          { term: archive.failedAt ? "시작·끝" : "시작", value: <><HistoryTime iso={archive.createdAt} />{archive.failedAt && <> – <HistoryTime iso={archive.failedAt} /></>}</> },
          { term: "실패 이유", value: <>{backupReason(result)}<span className={styles.factQualifier}>오류 코드 <code>{result}</code></span></> },
          { term: "남은 파일", value: "없음 — 만들던 파일은 지웠습니다" },
          ...(retryAt ? [{ term: "다음 시도", value: <HistoryTime iso={retryAt} /> }] : []),
        ]} />
      </Surface> : <Surface title="백업 정보">
        <Facts columns={2} items={[
          { term: "종류", value: <>{KIND[archive.kind]}{label && <span className={styles.factQualifier}>{label}</span>}</> },
          { term: "크기", value: backupSize(archive.sizeBytes) },
          { term: "만든 시각", value: <HistoryTime iso={archive.createdAt} /> },
          { term: "확인한 시각", value: verifiedAt ? <><HistoryTime iso={verifiedAt} /><span className={styles.factQualifier}>만들 때 데이터 전체를 읽어 확인했습니다</span></> : "—" },
          ...(missingFile ? [{ term: "파일", wide: true, value: <>이 서버에 파일 없음<span className={styles.factQualifier}>내려받기와 삭제 단추가 없습니다. 파일은 복원 전 서버의 저장 위치나 내려받은 사본에 있습니다.</span></> }] : []),
          ...(details ? [
            { term: "제품 버전", value: details.productVersion },
            { term: "아키텍처", value: details.architecture.toUpperCase() },
            { term: "PostgreSQL", value: details.pgMajor },
            { term: "마이그레이션", value: details.migrationLevel },
          ] : []),
          { term: "키", value: keyId ? <Link className={linkClassName()} href={`${BACKUPS}/keys/${keyId}`}>{keyId}</Link> : "—" },
          ...(details ? [{ term: "복원할 수 있는 이미지", value: `${details.minReaderVersion} 이상 · AMD64와 ARM64 모두` }] : []),
          { term: "자동 삭제", value: archive.kind === "scheduled"
            ? `예약 백업이 ${archive.keepScheduled ? `${archive.keepScheduled}개` : "보관 개수"}를 넘으면 오래된 것부터 지웁니다. 새 백업을 확인한 뒤에만 지웁니다.`
            : "자동으로 지우지 않습니다." },
          ...(downloadable && kept ? [{ term: "삭제", wide: true, value: <><StatusBadge tone="neutral" size="sm">서버 명령으로만 지울 수 있습니다</StatusBadge><span className={styles.factQualifier}>{kept} 웹 계정이 탈취돼도 복원할 백업이 모두 지워지지 않게 하는 제한입니다. 꼭 지워야 하면 서버에서 <code>nwui-backup delete</code>를 쓰세요.</span></> }] : []),
        ]} />
      </Surface>}
      {downloadable && <Surface title="서버에서 확인하기" description="키 없이도 파일 구조와 체크섬을 확인합니다. 키를 함께 주면 전체를 풀어 확인합니다. 복원은 하지 않습니다.">
        <div className={styles.panes}>
          <CodePane title="명령" headingLevel={3} code={`docker exec nginx-web-ui nwui-backup verify ${fileName}`} />
          {protection && <CodePane title="보호된 백업을 삭제하는 명령" headingLevel={3} code={`docker exec nginx-web-ui nwui-backup delete ${fileName}`} />}
        </div>
      </Surface>}
    </section>
  );
}

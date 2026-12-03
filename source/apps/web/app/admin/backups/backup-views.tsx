import Link from "next/link";
import {
  Banner, CodePane, Facts, Icon, PageHeader, StatusBadge, Surface, linkClassName,
  buttonClassName,
} from "@repo/ui";
import { Time } from "@/components/time/time";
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
      <PageHeader eyebrow={<Back>백업 목록</Back>} title={<><Time value={archive.createdAt} label="none" /> {KIND[archive.kind]} 백업</>}
        status={<ArchiveStatus result={result} size="md" />} description={fileName}
        actions={downloadable && <>
          <Link className={buttonClassName({ variant: "primary" })} href={`${BACKUPS}/${id}/download`}><Icon name="download" />내려받기</Link>
          {!protection && <Link className={buttonClassName({ variant: "dangerOutline" })} href={`${BACKUPS}/${id}/delete`}>삭제</Link>}
        </>} />
      {missingFile && <Banner tone="info" title="이 서버에 파일이 없어 내려받을 수 없습니다." />}
      {broken.length > 0 && <Banner tone="warning" title={`백업할 때 이미 열 수 없던 비밀값 ${brokenCount}개가 함께 저장됐습니다`}
        action={<Link className={buttonClassName({ variant: "secondary", size: "sm" })} href="/admin/secrets">저장된 비밀값</Link>}>{broken.map(([name, count]) => `${SECRET_LABEL.get(name) ?? "기타 저장된 비밀값"} ${count}개`).join(", ")}입니다. 「저장된 비밀값」에서 값을 다시 입력하세요.</Banner>}
      {failed ? <Surface title="실행 정보">
        <Facts columns={2} items={[
          { term: "종류", value: <>{KIND[archive.kind]}{label && <span className={styles.factQualifier}>{label}</span>}</> },
          { term: archive.failedAt ? "시작·끝" : "시작", value: <><Time value={archive.createdAt} />{archive.failedAt && <> – <Time value={archive.failedAt} /></>}</> },
          { term: "실패 이유", value: <>{backupReason(result)}<span className={styles.factQualifier}>오류 코드 <code>{result}</code></span></> },
          { term: "남은 파일", value: "없음 — 만들던 파일은 지웠습니다" },
          ...(retryAt ? [{ term: "다음 시도", value: <Time value={retryAt} /> }] : []),
        ]} />
      </Surface> : <Surface title="백업 정보">
        <Facts columns={2} items={[
          { term: "종류", value: <>{KIND[archive.kind]}{label && <span className={styles.factQualifier}>{label}</span>}</> },
          { term: "크기", value: backupSize(archive.sizeBytes) },
          { term: "만든 시각", value: <Time value={archive.createdAt} /> },
          { term: "확인한 시각", value: verifiedAt ? <><Time value={verifiedAt} /></> : "—" },
          ...(missingFile ? [{ term: "파일", wide: true, value: <>이 서버에 파일 없음</> }] : []),
          ...(details ? [
            { term: "제품 버전", value: details.productVersion },
            { term: "아키텍처", value: details.architecture.toUpperCase() },
            { term: "PostgreSQL", value: details.pgMajor },
            { term: "마이그레이션", value: details.migrationLevel },
          ] : []),
          { term: "키", value: keyId ? <Link className={linkClassName()} href={`${BACKUPS}/keys/${keyId}`}>{keyId}</Link> : "—" },
          ...(details ? [{ term: "복원할 수 있는 이미지", value: `${details.minReaderVersion} 이상 · 같은 아키텍처` }] : []),
          ...(archive.kind !== "scheduled" ? [{ term: "자동 삭제", value: "자동으로 지우지 않습니다." }] : []),
          ...(downloadable && kept ? [{ term: "삭제", wide: true, value: <><StatusBadge tone="neutral" size="sm">서버 명령으로만 지울 수 있습니다</StatusBadge><span className={styles.factQualifier}>{kept} 꼭 지워야 하면 서버에서 <code>nwui-backup delete</code>를 쓰세요.</span></> }] : []),
        ]} />
      </Surface>}
      {downloadable && <Surface title="서버에서 확인하기">
        <div className={styles.panes}>
          <CodePane title="명령" headingLevel={3} code={`docker exec nginx-web-ui nwui-backup verify ${fileName}`} />
          {protection && <CodePane title="보호된 백업을 삭제하는 명령" headingLevel={3} code={`docker exec nginx-web-ui nwui-backup delete ${fileName}`} />}
        </div>
      </Surface>}
    </section>
  );
}

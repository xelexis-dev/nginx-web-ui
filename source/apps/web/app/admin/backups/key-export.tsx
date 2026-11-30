"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { Banner, Button, Checkbox, CodePane, Icon, linkClassName } from "@repo/ui";
import { HistoryTime } from "@/components/history/history-time";
import { Attachment } from "./attachment";
import { BACKUPS, backupRequest, exportFailure, failure, type BackupSchema, type Failure } from "./backup-api";
import styles from "./backup.module.css";

export function KeyExport({ id, proofId, reveal, restart }: {
  id: string; proofId: string; reveal: BackupSchema<"BackupReveal">; restart: () => void;
}) {
  const base = `/keys/${id}/export`;
  const router = useRouter();
  const [visible, setVisible] = useState(true);
  const [expired, setExpired] = useState(false);
  const [download, setDownload] = useState<{ at?: string }>();
  const [downloadPending, setDownloadPending] = useState(false);
  const [downloadError, setDownloadError] = useState<Failure>();
  const [confirmed, setConfirmed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<Failure>();

  useEffect(() => {
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, Date.parse(reveal.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [reveal.expiresAt]);

  useEffect(() => {
    const hide = () => flushSync(() => setVisible(false));
    window.addEventListener("pagehide", hide);
    return () => window.removeEventListener("pagehide", hide);
  }, []);

  useEffect(() => {
    if (!downloadPending) return;
    let active = true;
    const poll = async () => {
      try {
        const status = await backupRequest<BackupSchema<"BackupExportStatus">>(`${base}/${proofId}`);
        if (active && status.downloaded) {
          setDownload({ at: status.downloadedAt ?? undefined });
          setDownloadPending(false);
        }
      } catch {
        // The attachment's error response, if received, supplies the specific reason.
      }
    };
    void poll();
    const timer = window.setInterval(poll, 800);
    const timeout = window.setTimeout(() => {
      setDownloadPending(false);
      setDownloadError({ code: "request_failed", message: "내려받기 결과를 확인하지 못했습니다." });
    }, 12_000);
    return () => { active = false; window.clearInterval(timer); window.clearTimeout(timeout); };
  }, [base, proofId, downloadPending]);

  async function confirm() {
    setConfirming(true);
    setConfirmError(undefined);
    try {
      await backupRequest(`${base}/confirm`, { proofId });
      setVisible(false);
      router.replace(`${BACKUPS}/keys/${id}`);
    } catch (error) {
      setConfirmError(failure(error));
      setConfirming(false);
    }
  }

  const again = <Button variant="secondary" size="sm" onClick={restart}>다시 본인 확인</Button>;
  if (!visible) return <Banner tone="info" title="키를 다시 보려면 본인 확인이 필요합니다." action={again} />;
  const errorBanner = downloadError && exportFailure(downloadError, true);
  return <>
    <Banner tone="warning" title="이 키는 이 화면에서만 보여 줍니다">
      새로 고치거나 이 화면을 떠나면 다시 보여 주지 않습니다. 다시 보려면 키 화면에서 본인 확인을 거쳐 다시 내보내야 합니다.
      키를 가진 사람은 이 키로 만든 백업을 모두 열 수 있으니, 비밀번호 관리자처럼 서버 밖 안전한 곳에 보관하세요.
    </Banner>
    <div className={styles.exportGroup}>
      <CodePane title={`키 ${id}`} variant="secret" code={reveal.text.trimEnd()}
        description={<>
          {reveal.shownAt && <><HistoryTime iso={reveal.shownAt} precision="clock" /> 보여 줌 · </>}
          {download ? <>{download.at && <HistoryTime iso={download.at} precision="clock" />} 파일 받음</>
            : expired ? "파일 받기 시간 지남"
              : <>파일 받기는 <HistoryTime iso={reveal.expiresAt} precision="clock" />까지 한 번</>}
        </>}
        actions={<Attachment endpoint={`${base}/download`} proofId={proofId}
          disabled={expired || !!download || downloadPending || !!downloadError}
          onStart={() => setDownloadPending(true)}
          onError={(error) => {
            if (error.code === "backup_proof_used") return; // Read the original download time from the operation.
            setDownloadPending(false);
            if (error.code === "backup_proof_expired") setExpired(true);
            else setDownloadError(error);
          }}><Icon name="download" />{download ? "파일 받음" : "파일로 받기"}</Attachment>} />
      {errorBanner && <Banner tone="error" title={errorBanner.title} action={again}>{errorBanner.body}</Banner>}
      {download && <Banner tone="success" title={<><code>nwui-backup-key-{id}.txt</code>를 내려받았습니다</>} action={again}>
        이 확인으로는 파일을 한 번만 받을 수 있습니다. 파일이 저장되지 않았다면 다시 본인 확인을 거쳐 받으세요. 같은 키가 나옵니다.
      </Banner>}
      {expired && !download && !errorBanner && <Banner tone="warning" title="파일 받기 시간이 지났습니다" action={again}>
        본인 확인 뒤 5분(<HistoryTime iso={reveal.expiresAt} precision="clock" />)이 지나 이 화면에서는 파일을 받을 수 없습니다.
        파일이 필요하면 다시 본인 확인을 하세요. 같은 키가 나옵니다.
      </Banner>}
      <Banner tone="warning" title="내려받은 파일은 이 컴퓨터의 내려받기 폴더에 남습니다. 서버와 다른 안전한 곳으로 옮긴 뒤 내려받기 폴더에서 지우세요." />
    </div>
    <section className={styles.exportGroup}>
      <h2>복원할 때</h2>
      <p>복원 명령에 키를 파일로 넘깁니다. 내려받은 파일을 그대로 쓰거나, 복사한 키를 같은 이름의 파일로 저장해 쓰세요. 순서는 <Link className={linkClassName()} href={`${BACKUPS}/restore`}>복원 방법</Link>에 있습니다.</p>
    </section>
    {confirmError && <Banner tone="error" title="저장을 확인하지 못했습니다" action={again}>{confirmError.message}</Banner>}
    <Checkbox checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} label="키를 서버 밖 안전한 곳에 저장했습니다."
      description="고르고 「완료」를 눌러야 내보낸 키로 기록됩니다. 파일을 받았다는 것만으로는 기록되지 않고, 그 전에 이 화면을 떠나면 내보내지 않은 상태로 남습니다." />
    <div><Button type="button" onClick={confirm} disabled={!confirmed || confirming} aria-busy={confirming}>완료</Button></div>
  </>;
}

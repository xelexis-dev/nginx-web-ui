"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { Banner, Button, Checkbox, CodePane, Icon } from "@repo/ui";
import { Time } from "@/components/time/time";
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
    <Banner tone="warning" title="이 키를 서버 밖 안전한 곳에 보관하세요">
      서버를 잃으면 이 키 없이는 백업을 복원할 수 없습니다. 다시 보려면 본인 확인이 필요합니다.
    </Banner>
    <div className={styles.exportGroup}>
      <CodePane title={`키 ${id}`} variant="secret" code={reveal.text.trimEnd()}
        description={<>
          {reveal.shownAt && <><Time value={reveal.shownAt} precision="time" label="none" /> 보여 줌 · </>}
          {download ? <>{download.at && <Time value={download.at} precision="time" />} 파일 받음</>
            : expired ? "파일 받기 시간 지남"
              : <>파일 받기는 <Time value={reveal.expiresAt} precision="time" />까지 한 번</>}
        </>}
        actions={<Attachment endpoint={`${base}/download`} proofId={proofId}
          disabled={expired || !!download || !!downloadError} pending={downloadPending}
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
        본인 확인 뒤 5분(<Time value={reveal.expiresAt} precision="time" />)이 지나 파일을 받을 수 없습니다. 다시 본인 확인을 하세요.
      </Banner>}
      <Banner tone="warning" title="서버와 다른 안전한 곳으로 옮긴 뒤 내려받기 폴더에서 지우세요." />
    </div>
    {confirmError && <Banner tone="error" title="저장을 확인하지 못했습니다" action={again}>{confirmError.message}</Banner>}
    <Checkbox checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} label="키를 서버 밖 안전한 곳에 저장했습니다."
      />
    <div><Button type="button" onClick={confirm} disabled={!confirmed} pending={confirming}>완료</Button></div>
  </>;
}

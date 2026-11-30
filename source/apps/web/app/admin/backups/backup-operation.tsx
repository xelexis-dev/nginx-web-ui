"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Banner, Button, Card, Field, FormBar, FormStack, Icon, PageHeader, TextInput, buttonClassName, formFieldsClassName, linkClassName } from "@repo/ui";
import { SixDigitCodeInput } from "@/components/auth/six-digit-code-input";
import { usePasskeySupport } from "@/lib/passkey-client";
import { HistoryTime } from "@/components/history/history-time";
import layout from "@/components/page-layout.module.css";
import { Attachment } from "./attachment";
import styles from "./backup.module.css";
import { RestoreRefreshBanner } from "./restore-notice";
import { KeyExport } from "./key-export";
import { BACKUPS, backupReason, backupRequest, exportFailure, failure, protectionReason, type BackupRequest, type BackupSchema, type Command, type Failure, type ProofOptions } from "./backup-api";

const LABEL = { download: "내려받기", delete: "삭제", settings: "저장", rotate: "새 키 만들기", retire: "키 폐기", export: "키 보기" };

export function BackupOperation({ command, options, back, title, description, archiveKeyId, children, protectedReason, retiredExportAt, ready = true, scheduleConfirmation, onScheduleConfirmationRequired }: {
  command: Command;
  options: ProofOptions;
  back: string;
  title?: string;
  description?: ReactNode;
  archiveKeyId?: string | null;
  retiredExportAt?: string;
  children?: ReactNode;
  protectedReason?: string;
  ready?: boolean;
  scheduleConfirmation?: BackupSchema<"BackupRestoreScheduleInput">;
  onScheduleConfirmationRequired?: () => void;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Failure>();
  const [request, setRequest] = useState<string>();
  const [archiveProof, setArchiveProof] = useState<string>();
  const [reveal, setReveal] = useState<(BackupSchema<"BackupReveal"> & { proofId: string })>();
  const [failedExport, setFailedExport] = useState<Failure>();
  const confirmationRequired = error?.code === "restore_schedule_confirmation_required";
  const refreshRequired = error?.code === "restore_refresh_needed" || (confirmationRequired && !onScheduleConfirmationRequired);
  const passkeySupported = usePasskeySupport();
  const controller = useRef<AbortController | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const [codeVersion, setCodeVersion] = useState(0);
  useEffect(() => () => controller.current?.abort(), []);

  useEffect(() => {
    if (!request) return;
    let active = true;
    const poll = async () => {
      try {
        const status = await backupRequest<BackupRequest>(`/requests/${request}`);
        if (!active || !status.finishedAt) return;
        setRequest(undefined);
        setPending(false);
        if (status.result === "ok") {
          if (command.action === "rotate" && !status.keyId) {
            setError({ code: "request_failed", message: "새 키 ID를 확인하지 못했습니다. 키 목록에서 만든 키를 확인하세요." });
            return;
          }
          router.replace(command.action === "delete" ? BACKUPS
            : command.action === "rotate" ? `${BACKUPS}/keys/${status.keyId}?request=${request}` : `${BACKUPS}/keys`);
          router.refresh();
          return;
        }
        const code = status.result ?? "request_failed";
        const message = code === "backup_delete_protected" ? protectionReason(status.protection ?? null) ?? "최근에 확인된 백업을 보호합니다."
          : code === "backup_delete_rate_limited" && status.retryMinutes
            ? `삭제 요청이 너무 잦습니다. ${status.retryMinutes}분 뒤 다시 시도하세요.`
            : backupReason(code) ?? "작업을 마치지 못했습니다.";
        setError({ code, message });
      } catch (error) {
        if (active) {
          setError(failure(error));
          setRequest(undefined);
          setPending(false);
        }
      }
    };
    const timer = window.setInterval(poll, 1500);
    return () => { active = false; window.clearInterval(timer); };
  }, [request, command.action, router]);

  async function perform(proofId: string) {
    switch (command.action) {
      case "download":
        setArchiveProof(proofId);
        return;
      case "export":
        try {
          const visible = await backupRequest<BackupSchema<"BackupReveal">>(`/keys/${command.id}/export/reveal`, { proofId });
          setReveal({ ...visible, proofId });
        } catch (error) {
          setFailedExport(failure(error));
        }
        return;
      case "settings": {
        const { enabled, localTime, keepScheduled } = command;
        if (enabled && scheduleConfirmation) {
          await backupRequest("/restore/confirm-schedule", scheduleConfirmation);
        }
        try {
          await backupRequest("/settings", { enabled, localTime, keepScheduled, proofId }, "PUT");
        } catch (error) {
          if (failure(error).code === "restore_schedule_confirmation_required") onScheduleConfirmationRequired?.();
          throw error;
        }
        router.replace(BACKUPS);
        router.refresh();
        return;
      }
      default: {
        const url = command.action === "delete" ? `/${command.id}/delete`
          : command.action === "retire" ? `/keys/${command.id}/retire` : "/keys/rotate";
        const queued = await backupRequest<{ id: string }>(url, { proofId });
        setRequest(queued.id);
      }
    }
  }

  async function authenticate(input: "authenticator" | "passkey", data?: FormData) {
    if (pending || !ready || refreshRequired) return;
    setPending(true);
    setError(undefined);
    setArchiveProof(undefined);
    try {
      let proof: BackupSchema<"BackupProof">;
      if (input === "authenticator") {
        proof = await backupRequest("/proof", {
          method: input, command,
          currentPassword: data?.get("currentPassword") ?? undefined, code: data?.get("code") ?? undefined,
        });
      } else {
        const abort = new AbortController();
        controller.current = abort;
        const start = await backupRequest<BackupSchema<"BackupProof">>("/proof", { method: "passkey_start", command });
        abort.signal.throwIfAborted();
        if (!start.publicKey) throw new Error("Passkey options missing");
        const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(start.publicKey as unknown as PublicKeyCredentialRequestOptionsJSON);
        const credential = await navigator.credentials.get({ publicKey, signal: abort.signal });
        abort.signal.throwIfAborted();
        if (!(credential instanceof PublicKeyCredential)) throw new Error("Passkey credential missing");
        proof = await backupRequest("/proof", { method: "passkey_finish", command, challengeId: start.id, credential: JSON.stringify(credential.toJSON()) });
      }
      const password = form.current?.elements.namedItem("currentPassword");
      if (password instanceof HTMLInputElement) password.value = "";
      setCodeVersion((version) => version + 1);
      await perform(proof.id);
    } catch (error) {
      if (error instanceof Error && ["NotAllowedError", "AbortError"].includes(error.name)) {
        setError({ code: "passkey_cancelled", message: "패스키 확인이 끝나지 않았습니다. 다시 시도하세요." });
      } else {
        setError(failure(error));
      }
    } finally {
      setPending(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void authenticate("authenticator", new FormData(event.currentTarget));
  }

  function restart() {
    setReveal(undefined);
    setFailedExport(undefined);
    setError(undefined);
  }

  const expiredDownload = command.action === "download" && error?.code === "backup_proof_expired";
  const fields = error?.fieldErrors;
  const fieldCount = Object.keys(fields ?? {}).length;
  const hasLocalFactor = options.authenticator || options.password;
  const hasFactor = hasLocalFactor || options.passkey;
  const destructive = command.action === "delete" || command.action === "retire";
  const exportError = failedExport && exportFailure(failedExport);
  const again = <Button variant="secondary" size="sm" onClick={restart}>다시 본인 확인</Button>;
  return <section className={layout.page}>
    <PageHeader title={title ?? LABEL[command.action]} description={description} />
    {reveal && command.action === "export" ? <KeyExport id={command.id} proofId={reveal.proofId} reveal={reveal} restart={restart} />
      : exportError ? <Banner tone="error" title={exportError.title} action={again}>{exportError.body}</Banner>
      : <>
        {refreshRequired
          ? <RestoreRefreshBanner settings onRefresh={() => window.location.reload()} />
          : confirmationRequired
            ? <Banner tone="warning" title="백업 키와 저장 위치를 확인하세요">확인란을 선택하고 다시 저장하세요.</Banner>
            : error && !fieldCount && <Banner tone={expiredDownload || error.code === "backup_delete_rate_limited" ? "warning" : "error"}
          title={expiredDownload ? "확인이 만료됐습니다 — 다시 확인하세요"
            : command.action === "download" ? "내려받기는 시작되지 않았습니다"
            : error.code === "backup_delete_protected" ? "서버 명령으로만 지울 수 있습니다" : error.message}>
          {expiredDownload ? "본인 확인은 5분 동안, 한 작업에만 쓸 수 있습니다. 내려받기는 시작되지 않았습니다."
            : command.action === "download" ? error.message
            : error.code === "backup_delete_protected" ? <>{error.message} 아무것도 지우지 않았습니다. 꼭 지워야 하면 서버에서 <code>nwui-backup delete</code>를 쓰세요.</>
            : command.action === "delete" ? "파일은 지우지 않았습니다." : undefined}
        </Banner>}
        {protectedReason && <Banner tone="error" title="서버 명령으로만 지울 수 있습니다">{protectedReason}</Banner>}
        {archiveProof && command.action === "download"
          ? <><Attachment key={archiveProof} endpoint={`/${command.id}/download`} proofId={archiveProof} automatic
              onError={(error) => { setError(error); setArchiveProof(undefined); }} />
            <Banner tone="info" title="내려받기를 시작했습니다" action={<Link className={linkClassName()} href={back}>백업 상세로</Link>} />
            <Button variant="secondary" onClick={() => setArchiveProof(undefined)}>다시 본인 확인</Button></>
          : <form ref={form} method="post" onSubmit={submit}>
            <FormStack>
              {command.action === "download" && <Banner tone="info" title={<>파일은 암호화돼 있습니다. 복원하려면 이 파일과 함께 백업 키{archiveKeyId && <> <code>{archiveKeyId}</code></>}가 필요합니다.</>} />}
              {command.action === "delete" && !protectedReason && <Banner tone="warning" title="삭제하면 되돌릴 수 없습니다">
                이 서버의 파일만 지웁니다. 내려받은 사본과 다른 곳의 사본은 그대로입니다.
              </Banner>}
              {retiredExportAt && <Banner tone="warning" title="폐기하면 이 서버에서 키를 지웁니다">
                이 키로 만든 백업 사본을 서버 밖에 두었다면, 그 사본은 <HistoryTime iso={retiredExportAt} precision="calendar" />에 내보낸 키로만 열 수 있습니다. 내보낸 키를 지우지 마세요.
              </Banner>}
              {command.action === "rotate" && <Banner tone="info" title="새 키를 만들면 다음 백업부터 새 키로 만듭니다">
                지금 키는 이전 키가 되고, 그 키로 만든 백업이 이 서버에 남아 있는 동안 폐기할 수 없습니다.
                서버 밖에 둔 예전 백업 사본은 계속 예전 키가 있어야 열립니다. 새 키도 만든 뒤 바로 내보내세요.
              </Banner>}
              {children}
              {!protectedReason && <Card id="backup-proof" title="본인 확인" errorCount={fieldCount}
                description="이 작업 한 번에만 쓰는 확인입니다. 확인한 뒤 5분 안에 끝내지 않으면 다시 확인해야 합니다.">
                {!hasFactor ? <Banner tone="error" title="이 계정으로는 본인 확인을 할 수 없습니다"
                  action={<Link className={buttonClassName({ variant: "secondary", size: "sm" })} href="/account/2fa">2단계 인증 설정</Link>}>
                  비밀번호도, 인증 앱이나 패스키도 없는 계정입니다(외부 로그인만 사용). 계정 → 2단계 인증에서 인증 앱을 등록한 뒤 다시 시도하세요. 서버의 <code>nwui-backup</code> 명령은 그대로 쓸 수 있습니다.
                </Banner> : <>
                  {hasLocalFactor && <div className={formFieldsClassName()}>
                    {options.password && <Field label="현재 비밀번호" htmlFor="backup-password" error={fields?.currentPassword} required>
                      <TextInput name="currentPassword" type="password" autoComplete="current-password" placeholder="현재 비밀번호 입력" required />
                    </Field>}
                    {options.password && !options.authenticator && !options.passkey && <p data-span="6" className={styles.passwordHint}>이 계정은 2단계 인증을 쓰지 않아 비밀번호만 확인합니다.</p>}
                    {options.authenticator && <Field label="인증 앱의 6자리 코드" htmlFor="backup-code" error={fields?.code}
                      hint={!options.password
                        ? "비밀번호가 없는 계정이라 인증 앱의 새 코드나 패스키로 확인합니다. 백업 코드는 쓸 수 없습니다."
                        : options.passkey ? "패스키를 쓰려면 아래 「패스키로 확인」을 누르세요. 백업 코드는 쓸 수 없습니다."
                          : "인증 앱에 표시된 새 코드를 입력하세요. 백업 코드는 쓸 수 없습니다."} required>
                      <SixDigitCodeInput key={codeVersion} name="code" autoComplete="one-time-code" required />
                    </Field>}
                  </div>}
                  {options.passkey && hasLocalFactor && <Button type="button" variant="secondary" size="sm" disabled={!passkeySupported || pending || !!request || !ready || refreshRequired}
                    onClick={() => void authenticate("passkey")}><Icon name="fingerprint" />패스키로 확인</Button>}
                </>}
              </Card>}
              <FormBar note={command.action === "download" ? "확인은 이 내려받기 한 번에만 쓰입니다." : undefined}>
                <Link className={buttonClassName({ variant: "secondary" })} href={back}>취소</Link>
                {!protectedReason && hasFactor && <Button variant={destructive ? "danger" : "primary"} type={hasLocalFactor ? "submit" : "button"}
                  aria-busy={pending || !!request} disabled={pending || !!request || !ready || refreshRequired || (!hasLocalFactor && !passkeySupported)}
                  onClick={hasLocalFactor ? undefined : () => void authenticate("passkey")}>
                  {request ? "처리 중…" : hasLocalFactor ? <>{command.action === "download" && <Icon name="download" />}{LABEL[command.action]}</> : "패스키로 확인"}
                </Button>}
              </FormBar>
            </FormStack>
          </form>}
      </>}
  </section>;
}

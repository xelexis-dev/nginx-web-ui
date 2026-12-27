"use client";

import { formErrorControl, useFormErrorFocus } from "@/lib/use-form-error-focus";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Banner, Button, Card, Field, FormBar, FormStack, Icon, PageHeader, TextInput, buttonClassName, formFieldsClassName, linkClassName } from "@repo/ui";
import { SixDigitCodeInput } from "@/components/auth/six-digit-code-input";
import { orderedErrors } from "@/components/form-errors";
import { TIMEOUT_ERROR, TIMEOUT_RELOAD, TIMEOUT_RETRY } from "@/lib/api-transport";
import { usePasskeySupport } from "@/lib/passkey-client";
import { Time } from "@/components/time/time";
import layout from "@/components/page-layout.module.css";
import { Attachment } from "./attachment";
import { RestoreRefreshBanner } from "./restore-notice";
import { KeyExport } from "./key-export";
import { BACKUPS, DELETE_NOT_SENT, REQUEST_TIME_OVER, backupRequest, commandReason, deleteNotStarted, exportFailure, failure, pollRefused, protectionReason, type Archive, type BackupRequest, type BackupSchema, type Command, type Failure, type ProofOptions } from "./backup-api";

const LABEL = { download: "내려받기", delete: "삭제", settings: "저장", rotate: "새 키 만들기", retire: "키 폐기", export: "키 보기" };

/** Lost polls in a row, about 30 s, that end the watching of a request. The worker looks for requests every 5 s. */
const LOST_POLLS = 20;

const KEYS = `${BACKUPS}/keys`;

function listKeys() {
  return backupRequest<BackupSchema<"BackupKeyDetail">[]>("/keys");
}

function readKeys() {
  return listKeys().catch(() => null);
}

/** The page of a key that is later than `keyBefore`, the date of the current key at the first press. */
function newKeyPage(keys: BackupSchema<"BackupKeyDetail">[] | null, keyBefore: string) {
  const current = keys?.find((key) => key.current);
  return current && Date.parse(current.createdAt) > Date.parse(keyBefore) ? `${KEYS}/${current.id}` : undefined;
}

/** Reads again what a command without a sure answer was to change. Returns the page that follows its success, or
 * nothing when the read does not prove it. Only the removal itself writes `deleted`, and only 「키 폐기」 takes a key
 * out of the list. */
async function provenPage(action: Command["action"], id?: string, keyBefore?: string) {
  if (action === "delete") {
    const archive = await backupRequest<Archive>(`/${id}`).catch(() => null);
    return archive?.result === "deleted" ? BACKUPS : undefined;
  }
  if (action === "retire") {
    const keys = await readKeys();
    return keys && !keys.some((key) => key.id === id) ? KEYS : undefined;
  }
  if (action === "rotate" && keyBefore) return newKeyPage(await readKeys(), keyBefore);
}

export function BackupOperation({ command, options, back, title, description, currentKeyExportHref, archiveKeyId, children, note, protectedReason, retiredExportAt, ready = true, scheduleConfirmation, onScheduleConfirmationRequired }: {
  command: Command;
  options: ProofOptions;
  back: string;
  title?: string;
  description?: ReactNode;
  currentKeyExportHref?: string;
  archiveKeyId?: string | null;
  retiredExportAt?: string;
  children?: ReactNode;
  /** Beside the buttons: the fields that keep 「저장」 disabled. */
  note?: ReactNode;
  protectedReason?: string;
  ready?: boolean;
  scheduleConfirmation?: BackupSchema<"BackupRestoreScheduleInput">;
  onScheduleConfirmationRequired?: () => void;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [method, setMethod] = useState<"authenticator" | "passkey">();
  const [error, setError] = useState<Failure & { fromInput?: boolean; notDeleted?: boolean }>();
  const focusError = useFormErrorFocus(error, {
    failed: error?.fromInput === true,
    target: (form) => form.ownerDocument.getElementById("backup-proof-error") ??
      orderedErrors(error?.fieldErrors, { currentPassword: "backup-password", code: "backup-code" })
        .map(([name]) => formErrorControl(form, name)).find(Boolean),
  });
  const [request, setRequest] = useState<string>();
  const [archiveProof, setArchiveProof] = useState<string>();
  const [reveal, setReveal] = useState<(BackupSchema<"BackupReveal"> & { proofId: string })>();
  const [failedExport, setFailedExport] = useState<Failure>();
  const confirmationRequired = error?.code === "restore_schedule_confirmation_required";
  const refreshRequired = error?.code === "restore_refresh_needed" || (confirmationRequired && !onScheduleConfirmationRequired);
  const passkeySupported = usePasskeySupport();
  const controller = useRef<AbortController | null>(null);
  const left = useRef(false);
  const keyBefore = useRef<string>(undefined);
  const form = useRef<HTMLFormElement>(null);
  const [codeVersion, setCodeVersion] = useState(0);
  const { action } = command;
  // Showing a key changes nothing, and the settings stand in no list.
  const late = action === "export" ? TIMEOUT_RETRY : action === "settings" ? TIMEOUT_RELOAD : TIMEOUT_ERROR;
  const target = command.action === "delete" || command.action === "retire" ? command.id : undefined;
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
      controller.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!request) return;
    let active = true;
    let lost = 0;
    const poll = async () => {
      try {
        const status = await backupRequest<BackupRequest>(`/requests/${request}`);
        lost = 0;
        if (!active || !status.finishedAt) return;
        const notDeleted = deleteNotStarted(status.result ?? "");
        const ok = status.result === "ok";
        const proven = ok || notDeleted ? undefined : await provenPage(action, target, keyBefore.current);
        if (!active) return;
        setRequest(undefined);
        setPending(false);
        if (ok && action === "rotate" && !status.keyId) {
          setError({ code: "request_failed", message: "새 키 ID를 확인하지 못했습니다. 키 목록에서 만든 키를 확인하세요." });
          return;
        }
        if (ok || proven) {
          router.replace(proven ?? (action === "delete" ? BACKUPS
            : action === "rotate" ? `${KEYS}/${status.keyId}?request=${request}` : KEYS));
          router.refresh();
          return;
        }
        const code = status.result ?? "request_failed";
        const message = code === "backup_delete_protected" ? protectionReason(status.protection ?? null) ?? "최근에 확인된 백업을 보호합니다."
          : code === "backup_delete_rate_limited" && status.retryMinutes
            ? `삭제 요청이 너무 잦습니다. ${status.retryMinutes}분 뒤 다시 시도하세요.`
            : commandReason(action, code) ?? "작업을 마치지 못했습니다.";
        setError({ code, message, notDeleted });
      } catch (error) {
        if (!active) return;
        const failed = failure(error);
        const mayRun = !pollRefused(failed.code);
        // The request is queued and runs without this page. Polls still open after the last one do not end it again.
        if (mayRun && ++lost !== LOST_POLLS) return;
        const proven = await provenPage(action, target, keyBefore.current);
        if (!active) return;
        setRequest(undefined);
        setPending(false);
        if (!proven) {
          setError(mayRun ? { code: REQUEST_TIME_OVER, message: TIMEOUT_ERROR } : failed);
          return;
        }
        // The page of the key asks the API whether this request made it, and says so only then.
        router.replace(action === "rotate" ? `${proven}?request=${request}` : proven);
        router.refresh();
      }
    };
    const timer = window.setInterval(poll, 1500);
    return () => { active = false; window.clearInterval(timer); };
  }, [request, action, target, router]);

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
          setFailedExport(failure(error, late));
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
        if (left.current) return;
        router.replace(BACKUPS);
        router.refresh();
        return;
      }
      default: {
        const url = command.action === "delete" ? `/${command.id}/delete`
          : command.action === "retire" ? `/keys/${command.id}/retire` : "/keys/rotate";
        if (command.action === "rotate") {
          // Every press waits for a list that can be read: only its date tells the new key from the old one.
          const keys = await listKeys();
          // A second press goes to the key of a first one whose answer was lost, instead of making another.
          const made = keyBefore.current && newKeyPage(keys, keyBefore.current);
          if (made) {
            if (left.current) return;
            router.replace(made);
            router.refresh();
            return;
          }
          keyBefore.current ??= keys.find((key) => key.current)?.createdAt;
        }
        const queued = await backupRequest<{ id: string }>(url, { proofId });
        setRequest(queued.id);
      }
    }
  }

  async function authenticate(input: "authenticator" | "passkey", data?: FormData) {
    if (pending || !ready || refreshRequired) return;
    setPending(true);
    setMethod(input);
    setError(undefined);
    setArchiveProof(undefined);
    let sent = false;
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
      sent = true;
      await perform(proof.id);
    } catch (error) {
      if (error instanceof Error && ["NotAllowedError", "AbortError"].includes(error.name)) {
        setError({ code: "passkey_cancelled", message: "패스키 확인이 끝나지 않았습니다. 다시 시도하세요.", notDeleted: !sent });
      } else {
        const failed = failure(error, action === "delete" && !sent ? DELETE_NOT_SENT : late);
        // `DELETE_NOT_SENT` says itself that the file is still there.
        const notDeleted = sent ? deleteNotStarted(failed.code) : failed.code !== REQUEST_TIME_OVER;
        const proven = sent && !notDeleted ? await provenPage(action, target, keyBefore.current) : undefined;
        if (proven) {
          if (left.current) return;
          router.replace(proven);
          router.refresh();
          return;
        }
        setError({ ...failed, fromInput: input === "authenticator", notDeleted });
      }
    } finally {
      setPending(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    if (!pending && ready && !refreshRequired) focusError(event);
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
  const busy = pending || !!request;
  const byPasskeyButton = hasLocalFactor && method === "passkey";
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
            : error && !fieldCount && <Banner id="backup-proof-error" tone={expiredDownload || error.code === "backup_delete_rate_limited" ? "warning" : "error"}
          title={expiredDownload ? "확인이 만료됐습니다 — 다시 확인하세요"
            : command.action === "download" ? "내려받기는 시작되지 않았습니다"
            : error.code === "backup_delete_protected" ? "서버 명령으로만 지울 수 있습니다" : error.message}>
          {expiredDownload ? "본인 확인은 5분 동안, 한 작업에만 쓸 수 있습니다. 내려받기는 시작되지 않았습니다."
            : command.action === "download" ? error.message
            : error.code === "backup_delete_protected" ? <>{error.message} 아무것도 지우지 않았습니다. 꼭 지워야 하면 서버에서 <code>nwui-backup delete</code>를 쓰세요.</>
            : command.action === "delete" && error.notDeleted ? "파일은 지우지 않았습니다." : undefined}
        </Banner>}
        {protectedReason && <Banner tone="error" title="서버 명령으로만 지울 수 있습니다">{protectedReason}</Banner>}
        {archiveProof && command.action === "download"
          ? <><Attachment key={archiveProof} endpoint={`/${command.id}/download`} proofId={archiveProof} automatic
              onError={(error) => { setError(error); setArchiveProof(undefined); }} />
            <Banner tone="info" title="내려받기를 시작했습니다" action={<Link className={linkClassName()} href={back}>백업 상세로</Link>} />
            <Button variant="secondary" onClick={() => setArchiveProof(undefined)}>다시 본인 확인</Button></>
          : <form ref={form} method="post" onSubmit={submit} noValidate>
            <FormStack>
              {command.action === "download" && <Banner tone="info" title={<>복원하려면 백업 키{archiveKeyId && <> <code>{archiveKeyId}</code></>}가 필요합니다.</>} />}
              {command.action === "delete" && !protectedReason && <Banner tone="warning" title="삭제하면 되돌릴 수 없습니다" />}
              {retiredExportAt && <Banner tone="warning" title="폐기하면 이 서버에서 키를 지웁니다">
                서버 밖 백업 사본은 <Time value={retiredExportAt} precision="date" />에 내보낸 키로만 열 수 있습니다. 내보낸 키를 지우지 마세요.
              </Banner>}
              {command.action === "rotate" && <Banner tone={currentKeyExportHref ? "warning" : "info"}
                title="새 키를 만들면 다음 백업부터 새 키로 만듭니다"
                action={currentKeyExportHref && <Link className={buttonClassName({ variant: "secondary", size: "sm" })}
                  href={currentKeyExportHref}>지금 키 내보내기</Link>}>
                서버 밖 예전 백업 사본은 예전 키로만 열립니다. 새 키도 만든 뒤 바로 내보내세요.
                {currentKeyExportHref && <><br />지금 키를 아직 내보내지 않았습니다. 새 키를 만들기 전에 먼저 내보내세요.</>}
              </Banner>}
              {children}
              {!protectedReason && <Card id="backup-proof" title="본인 확인" errorCount={fieldCount}
                description="5분 안에 끝내지 않으면 다시 확인해야 합니다.">
                {!hasFactor ? <Banner tone="error" title="이 계정으로는 본인 확인을 할 수 없습니다"
                  action={<Link className={buttonClassName({ variant: "secondary", size: "sm" })} href="/account/2fa">2단계 인증 설정</Link>}>
                  계정 → 2단계 인증에서 인증 앱을 등록한 뒤 다시 시도하세요.
                </Banner> : <>
                  {hasLocalFactor && <div className={formFieldsClassName()}>
                    {options.password && <Field label="현재 비밀번호" htmlFor="backup-password" error={fields?.currentPassword} required>
                      <TextInput name="currentPassword" type="password" autoComplete="current-password" required />
                    </Field>}
                    {options.authenticator && <Field label="인증 앱의 6자리 코드" htmlFor="backup-code" error={fields?.code}
                      hint="백업 코드는 쓸 수 없습니다." required>
                      <SixDigitCodeInput key={codeVersion} name="code" autoComplete="one-time-code" required />
                    </Field>}
                  </div>}
                  {options.passkey && hasLocalFactor && <Button type="button" variant="secondary" size="sm" pending={busy && byPasskeyButton} pendingLabel="확인 중…"
                    disabled={!passkeySupported || busy || !ready || refreshRequired}
                    onClick={() => void authenticate("passkey")}><Icon name="fingerprint" />패스키로 확인</Button>}
                </>}
              </Card>}
              <FormBar note={note}>
                <Link className={buttonClassName({ variant: "secondary" })} href={back}>취소</Link>
                {!protectedReason && hasFactor && <Button variant={destructive ? "danger" : "primary"} type={hasLocalFactor ? "submit" : "button"}
                  pending={busy && !byPasskeyButton} pendingLabel="처리 중…" disabled={busy || !ready || refreshRequired || (!hasLocalFactor && !passkeySupported)}
                  onClick={hasLocalFactor ? undefined : () => void authenticate("passkey")}>
                  {hasLocalFactor ? <>{command.action === "download" && <Icon name="download" />}{LABEL[command.action]}</> : "패스키로 확인"}
                </Button>}
              </FormBar>
            </FormStack>
          </form>}
      </>}
  </section>;
}

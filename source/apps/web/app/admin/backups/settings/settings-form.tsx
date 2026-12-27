"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { Banner, Card, Checkbox, Field, Switch, TextInput, formFieldsClassName, linkClassName } from "@repo/ui";
import { BACKUPS, HOST_BACKUP_FOLDER, backupSize, type BackupSchema, type ProofOptions, type Settings } from "../backup-api";
import { zoneLabel } from "@repo/presentation/time";
import { Time, useTimeZone } from "@/components/time/time";
import type { RestoreRecord } from "../restore-notice";
import { BackupOperation } from "../backup-operation";

function browserTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
const subscribe = () => () => {};
const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const validTime = (value: string) => TIME.test(value);
// A number input hands over an empty string for input it cannot read, which is refused here as well.
const validKeep = (value: string) => /^[0-9]+$/.test(value) && Number(value) >= 3 && Number(value) <= 90;

export function BackupSettings({ settings, options, restore, currentKey }: {
  settings: Settings;
  options: ProofOptions;
  restore?: RestoreRecord | null;
  currentKey?: BackupSchema<"BackupKey">;
}) {
  const { localTime, keepScheduled, timeZone, location, freeBytes } = settings;
  const [enabled, setEnabled] = useState(settings.enabled);
  const [time, setTime] = useState(localTime);
  const [keep, setKeep] = useState(String(keepScheduled));
  // A wrong value is named once the field is left, and until it is corrected.
  const [timeLeft, setTimeLeft] = useState(!validTime(localTime));
  const [keepLeft, setKeepLeft] = useState(!validKeep(String(keepScheduled)));
  const [confirmationRequired, setConfirmationRequired] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const needsConfirmation = confirmationRequired || !!settings.restoreScheduleConfirmationRequired;
  const browserZone = useSyncExternalStore(subscribe, browserTimeZone, () => undefined);
  const browserTime = browserZone && browserZone !== timeZone
    ? scheduleBrowserTime(time, timeZone, browserZone) : undefined;
  const zone = useTimeZone();
  const offset = zoneLabel(Date.now(), zone);
  const hostFolder = location === HOST_BACKUP_FOLDER;
  const locationLabel = hostFolder ? "호스트 폴더" : "기본 폴더";
  const scheduleConfirmation: BackupSchema<"BackupRestoreScheduleInput"> | undefined =
    enabled && needsConfirmation && restore && currentKey?.savedAt && confirmed
      ? { epoch: restore.epoch, keyId: currentKey.id, location: hostFolder ? "external" : "internal" }
      : undefined;
  const timeError = enabled && timeLeft && !validTime(time);
  const keepError = enabled && keepLeft && !validKeep(keep);
  const wrong = [timeError && "「실행 시각」", keepError && "「보관할 예약 백업」"].filter(Boolean).join("과 ");
  const ready = !enabled || (validTime(time) && validKeep(keep) && (!needsConfirmation || !!scheduleConfirmation));
  return <BackupOperation
    command={{ action: "settings", enabled, localTime: enabled ? time : localTime, keepScheduled: enabled ? Number(keep) : keepScheduled }}
    title="자동 백업 설정" options={options} back={BACKUPS} ready={ready} note={wrong ? `${wrong}을 고치세요.` : undefined}
    scheduleConfirmation={scheduleConfirmation}
    onScheduleConfirmationRequired={restore ? () => { setConfirmationRequired(true); setConfirmed(false); } : undefined}>
    {restore && needsConfirmation && <Banner tone="warning" title="복원하면서 자동 백업을 껐습니다">
      {restore.previousSchedule && (restore.previousSchedule.enabled
        ? `복원 전에는 켜져 있었습니다(매일 ${restore.previousSchedule.localTime}, 예약 백업 ${restore.previousSchedule.keepScheduled}개 보관). `
        : "복원 전에는 꺼져 있었습니다. ")}
      백업 키와 저장 위치를 확인한 뒤 다시 켜세요.
    </Banner>}
    <Card id="backup-schedule" title="자동 백업" off={!enabled} errorCount={Number(timeError) + Number(keepError)}
      actions={<Switch label="자동 백업 사용" visibleLabel="사용" checked={enabled} onCheckedChange={(checked) => {
        setEnabled(checked);
        if (!checked) setConfirmed(false);
      }} />}>
      <div className={formFieldsClassName()}>
        <Field label="실행 시각" htmlFor="backup-time" span={4} hint={browserTime ? `이 브라우저 기준 ${browserTime}` : undefined}
          error={timeError ? "03:30처럼 두 자리씩 입력하세요. (00:00–23:59)" : undefined}>
          <TextInput inputMode="text" placeholder="03:00" maxLength={5} value={time}
            onChange={(event) => { setTime(event.target.value); if (validTime(event.target.value)) setTimeLeft(false); }}
            onBlur={() => setTimeLeft(!validTime(time))} required={enabled} disabled={!enabled} />
        </Field>
        <Field label="시간대" htmlFor="backup-timezone" span={4}>
          <TextInput value={zone === offset ? zone : `${zone} · ${offset}`} readOnly />
        </Field>
        <Field label="보관할 예약 백업" htmlFor="backup-keep" span={4} hint={keepError ? undefined : "3–90개"}
          error={keepError ? "3–90 사이의 정수로 입력하세요." : undefined}>
          <TextInput type="number" suffix="개" value={keep}
            onChange={(event) => { setKeep(event.target.value); if (validKeep(event.target.value)) setKeepLeft(false); }}
            onBlur={() => setKeepLeft(!validKeep(keep))} min={3} max={90} required={enabled} disabled={!enabled} />
        </Field>
      </div>
      {enabled && needsConfirmation && restore && (currentKey?.savedAt
        ? <Checkbox id="restore-schedule-confirmation" checked={confirmed} required onChange={(event) => setConfirmed(event.target.checked)}
            label={<>백업 키 <code>{currentKey.id}</code> (<Time value={currentKey.savedAt} precision="date" /> 내보냄)를 서버 밖에 보관하고 있고, 저장 위치({locationLabel})를 확인했습니다.</>}
            />
        : <Banner tone="warning" title="백업 키를 먼저 내보내고 저장을 확인하세요"
            action={<Link className={linkClassName()} href={currentKey ? `${BACKUPS}/keys/${currentKey.id}/export` : `${BACKUPS}/keys`}>백업 키 관리</Link>} />)}
    </Card>
    <Card id="backup-location" title="저장 위치">
      <div className={formFieldsClassName()}>
        <Field label="저장 위치" htmlFor="backup-folder" span={8} hint={hostFolder ? undefined : <>
          호스트 폴더를 <code>{HOST_BACKUP_FOLDER}</code>에 연결하고 컨테이너를 다시 만드세요.
        </>}>
          <TextInput value={`${hostFolder ? "호스트 폴더" : "기본 폴더"} · ${location}`} readOnly />
        </Field>
        {freeBytes != null && <Field label="남은 공간" htmlFor="backup-space" span={4}>
          <TextInput value={backupSize(freeBytes)} readOnly />
        </Field>}
      </div>
    </Card>
  </BackupOperation>;
}

export function scheduleBrowserTime(time: string, timeZone: string, browserZone: string, now = new Date()): string | undefined {
  if (!TIME.test(time)) return undefined;
  try {
    const formatter = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const parts = Object.fromEntries(formatter.formatToParts(now).map(({ type, value }) => [type, value]));
    const localNow = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00Z`);
    const localTarget = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${time}:00Z`);
    const offset = localNow - Math.floor(now.getTime() / 60_000) * 60_000;
    return new Intl.DateTimeFormat("ko-KR", { timeZone: browserZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(localTarget - offset));
  } catch {
    // A container using a non-IANA zone still shows its configured zone and time.
    return undefined;
  }
}

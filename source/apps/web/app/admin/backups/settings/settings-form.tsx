"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { Banner, Card, Checkbox, Field, Switch, TextInput, formFieldsClassName, linkClassName } from "@repo/ui";
import { BACKUPS, HOST_BACKUP_FOLDER, backupSize, type BackupSchema, type ProofOptions, type Settings } from "../backup-api";
import { HistoryTime } from "@/components/history/history-time";
import type { RestoreRecord } from "../restore-notice";
import styles from "../backup.module.css";
import { BackupOperation } from "../backup-operation";

function browserTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
const subscribe = () => () => {};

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
  const [confirmationRequired, setConfirmationRequired] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const needsConfirmation = confirmationRequired || !!settings.restoreScheduleConfirmationRequired;
  const browserZone = useSyncExternalStore(subscribe, browserTimeZone, () => undefined);
  const browserTime = browserZone && browserZone !== timeZone
    ? scheduleBrowserTime(time, timeZone, browserZone) : undefined;
  const hostFolder = location === HOST_BACKUP_FOLDER;
  const locationLabel = hostFolder ? "호스트 폴더" : "기본 폴더";
  const scheduleConfirmation: BackupSchema<"BackupRestoreScheduleInput"> | undefined =
    enabled && needsConfirmation && restore && currentKey?.savedAt && confirmed
      ? { epoch: restore.epoch, keyId: currentKey.id, location: hostFolder ? "external" : "internal" }
      : undefined;
  const validSchedule = /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time) && /^[0-9]+$/.test(keep)
    && Number(keep) >= 3 && Number(keep) <= 90;
  const ready = !enabled || (validSchedule && (!needsConfirmation || !!scheduleConfirmation));
  return <BackupOperation
    command={{ action: "settings", enabled, localTime: enabled ? time : localTime, keepScheduled: enabled ? Number(keep) : keepScheduled }}
    title="자동 백업 설정" description="매일 정한 시각에 백업을 만들고, 정한 개수만큼 보관합니다." options={options} back={BACKUPS} ready={ready}
    scheduleConfirmation={scheduleConfirmation}
    onScheduleConfirmationRequired={restore ? () => { setConfirmationRequired(true); setConfirmed(false); } : undefined}>
    {restore && needsConfirmation && <Banner tone="warning" title="복원하면서 자동 백업을 껐습니다">
      {restore.previousSchedule && (restore.previousSchedule.enabled
        ? `복원 전에는 켜져 있었습니다(매일 ${restore.previousSchedule.localTime}, 예약 백업 ${restore.previousSchedule.keepScheduled}개 보관). `
        : "복원 전에는 꺼져 있었습니다. ")}
      백업 키와 저장 위치를 확인한 뒤 다시 켜세요.
    </Banner>}
    <Card id="backup-schedule" title="자동 백업" off={!enabled}
      description={enabled ? "매일 한 번 백업을 만듭니다." : "꺼져 있으면 자동으로 만드는 백업이 없습니다."}
      actions={<Switch label="자동 백업 사용" visibleLabel="사용" checked={enabled} onCheckedChange={(checked) => {
        setEnabled(checked);
        if (!checked) setConfirmed(false);
      }} />}>
      <div className={formFieldsClassName()}>
        <Field label="실행 시각" htmlFor="backup-time" span={4} hint={<>컨테이너 시간대({timeZone}) 기준입니다.{browserTime && <> 이 브라우저 기준으로는 {browserTime}입니다.</>}</>}>
          <TextInput inputMode="text" placeholder="03:00" maxLength={5} value={time} onChange={(event) => setTime(event.target.value)} required={enabled} disabled={!enabled} />
        </Field>
        <Field label="시간대" htmlFor="backup-timezone" span={4} hint={timeZone === "UTC" ? "TZ를 지정하지 않으면 UTC를 씁니다. 바꾸려면 TZ 환경 변수를 넣고 컨테이너를 다시 만드세요." : "바꾸려면 TZ 환경 변수를 바꾸고 컨테이너를 다시 만드세요."}>
          <TextInput value={timeZone} readOnly />
        </Field>
        <Field label="보관할 예약 백업" htmlFor="backup-keep" span={4} hint="3–90개. 새 백업을 확인한 뒤에만 오래된 예약 백업을 지웁니다.">
          <TextInput type="number" suffix="개" value={keep} onChange={(event) => setKeep(event.target.value)} min={3} max={90} required={enabled} disabled={!enabled} />
        </Field>
      </div>
      {enabled && needsConfirmation && restore && (currentKey?.savedAt
        ? <Checkbox id="restore-schedule-confirmation" checked={confirmed} required onChange={(event) => setConfirmed(event.target.checked)}
            label={<>백업 키 <code>{currentKey.id}</code> (<HistoryTime iso={currentKey.savedAt} precision="calendar" /> 내보냄)를 서버 밖에 보관하고 있고, 저장 위치({locationLabel})를 확인했습니다.</>}
            description="복원한 설치에서 자동 백업을 처음 켤 때만 묻습니다." />
        : <Banner tone="warning" title="백업 키를 먼저 내보내고 저장을 확인하세요"
            action={<Link className={linkClassName()} href={currentKey ? `${BACKUPS}/keys/${currentKey.id}/export` : `${BACKUPS}/keys`}>백업 키 관리</Link>} />)}
      <p className={styles.prose}>「지금 백업」과 서버 명령으로 만든 백업은 자동으로 지우지 않습니다. 가장 최근에 확인된 백업은 개수를 넘어도 지우지 않습니다. 컨테이너가 꺼져 있어 시각을 놓치면, 다시 켜진 뒤 한 번만 만듭니다.</p>
    </Card>
    <Card id="backup-location" title="저장 위치">
      <div className={formFieldsClassName()}>
        <Field label="저장 위치" htmlFor="backup-folder" span={8} hint={<>
          {hostFolder ? "컨테이너에 연결된 호스트 폴더입니다." : "앱 볼륨 안의 폴더입니다."} 화면에서는 바꿀 수 없습니다.
          {!hostFolder && <> 바꾸려면 호스트 폴더를 <code>{HOST_BACKUP_FOLDER}</code>에 연결하고 컨테이너를 다시 만드세요.</>}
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
  if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time)) return undefined;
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

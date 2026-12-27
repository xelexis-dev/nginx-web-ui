import Link from "next/link";
import {
  Banner, EmptyState, Facts, Icon, KpiRow, PageHeader, StatusBadge,
  Surface, Table, Td, Th, Tr, linkClassName,
} from "@repo/ui";
import { backupScheduleTimes } from "@/app/admin/backups/backup-api";
import backupStyles from "@/app/admin/backups/backup.module.css";
import { BackupStorageStatus, RunHealth } from "@/app/admin/backups/backup-health";
import type { AdminDashboardVM } from "@/lib/admin-dashboard-read";
import { userName } from "@/lib/user-name";
import type { Optional } from "@/lib/optional";
import { Time, ZoneLabel } from "@/components/time/time";
import layout from "@/components/page-layout.module.css";
import overview from "@/components/operations/overview.module.css";
import styles from "./admin-dashboard.module.css";

function PanelFailure({ values }: { values: Optional<unknown>[] }) {
  const failures = values.flatMap((value) =>
    value.ok ? [] : [value.reason === "error" ? value.message : "권한이 없습니다."]);
  return failures.length > 0 ? (
    <Banner tone="warning" title={<>읽지 못했습니다: {[...new Set(failures)].join(" · ")}</>} />
  ) : null;
}

function CardLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className={linkClassName({ variant: "back" })}>
      {label} <Icon name="chevronRight" size={14} />
    </Link>
  );
}

function AccessCard({ vm }: { vm: AdminDashboardVM }) {
  const { users, pending, activeTokens, connectedGateways } = vm;
  const metric = (value: number | undefined) => value?.toLocaleString("ko-KR") ?? "—";
  return (
    <Surface variant="boxed" title="사용자와 접근" actions={<CardLink href="/admin/users" label="사용자" />}>
      <div className={overview.stack}>
        <PanelFailure values={[users, pending, activeTokens, connectedGateways]} />
        <KpiRow ruled={false} columns={4} label="사용자와 접근" items={[
          {
            label: "사용자",
            icon: <Icon name="users" />,
            value: metric(users.ok ? users.data.count : undefined),
            note: users.ok && Object.entries(users.data.roles)
              .map(([role, count]) => `${role} ${metric(count)}`).join(" · "),
          },
          { label: "승인 대기", icon: <Icon name="pending" />, value: metric(pending.ok ? pending.data.length : undefined) },
          { label: "활성 서버 토큰", icon: <Icon name="tokens" />, value: metric(activeTokens.ok ? activeTokens.data : undefined) },
          { label: "연결된 게이트웨이", icon: <Icon name="security" />, value: metric(connectedGateways.ok ? connectedGateways.data : undefined) },
        ]} />
      </div>
    </Surface>
  );
}

function PendingCard({ pending }: Pick<AdminDashboardVM, "pending">) {
  const rows = pending.ok ? pending.data.slice(0, 5) : [];
  const attempts = rows.map((row) => row.createdAt);
  return (
    <Surface variant="boxed" title="승인 대기" actions={<CardLink href="/admin/pending" label="승인 대기" />} flush>
      {!pending.ok ? (
        <div className={overview.inset}><PanelFailure values={[pending]} /></div>
      ) : rows.length === 0 ? (
        <div className={overview.emptyInset}><EmptyState description="승인을 기다리는 사람이 없습니다." /></div>
      ) : (
        <Table label="승인 대기" narrow="stacked">
          <thead>
            <Tr><Th>사용자</Th><Th>공급자</Th><Th>처음 시도<ZoneLabel values={attempts} /></Th></Tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <Tr key={row.id}>
                <Td cell="primary" wrap secondary={row.email && row.displayName != null ? row.email : undefined}>
                  {userName(row)}
                </Td>
                <Td cell="meta" label="공급자">{row.provider ?? "—"}</Td>
                <Td cell="meta" label="처음 시도"><Time value={row.createdAt} precision="minutes" column={attempts} /></Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
    </Surface>
  );
}

function BackupCard({ backups }: Pick<AdminDashboardVM, "backups">) {
  const settings = backups.ok ? backups.data.settings : null;
  const times = settings && backupScheduleTimes(settings);
  return (
    <Surface variant="boxed" title="백업" actions={<CardLink href="/admin/backups" label="백업" />}>
      {backups.ok && settings && times ? (
        <div className={overview.stack}>
          <RunHealth data={backups.data} />
          <Facts items={[
            { term: "자동 백업", value: <>
              <StatusBadge tone={settings.enabled ? "success" : "neutral"}>{settings.enabled ? "켜짐" : "꺼짐"}</StatusBadge>
              <span className={overview.muted}> · 매일 {settings.localTime}</span>
            </> },
            { term: "마지막 성공", value: settings.lastSuccessAt ? <Time value={settings.lastSuccessAt} precision="minutes" /> : "—" },
            ...(times.retryAt ? [{ term: "기록된 재시도", value: <>
              <Time value={times.retryAt} precision="minutes" />
              {times.retryElapsed && <span className={backupStyles.factQualifier}>지난 시각</span>}
            </> }] : []),
            ...(!times.retryAt || times.retryElapsed ? [{ term: "다음 정기 실행",
              value: times.regularAt ? <Time value={times.regularAt} precision="minutes" /> : "—" }] : []),
            { term: "저장 위치", value: <BackupStorageStatus data={backups.data} /> },
          ]} />
        </div>
      ) : <PanelFailure values={[backups]} />}
    </Surface>
  );
}

function AttentionCard({ vm }: { vm: AdminDashboardVM }) {
  const { brokenSecrets, mail, failedWebhooks, smtp } = vm;
  const sources = [
    { name: "저장된 비밀값", value: brokenSecrets },
    { name: "메일", value: mail },
    { name: "Webhook", value: failedWebhooks },
    { name: "SMTP 설정", value: smtp },
  ];
  const failures = new Map<string, string[]>();
  for (const { name, value } of sources) {
    if (value.ok) continue;
    const message = value.reason === "error" ? value.message : "권한이 없습니다.";
    failures.set(message, [...(failures.get(message) ?? []), name]);
  }
  const count = brokenSecrets.ok ? brokenSecrets.data : 0;
  const deliveries = [
    ...(mail.ok ? mail.data.failures.map((row) => ({ ...row, href: "/admin/notifications/mail", kind: "메일" })) : []),
    ...(failedWebhooks.ok ? failedWebhooks.data.map((row) => ({ ...row, href: "/admin/notifications/webhooks", kind: "Webhook" })) : []),
  ];
  const smtpReason = smtp.ok ? smtp.data : null;
  const activeCount = mail.ok ? mail.data.activeCount : 0;
  const passwordUnreadable = smtpReason === "password-unreadable";
  const smtpOff = activeCount > 0 && (smtpReason === "disabled" || smtpReason === "not-configured");
  return (
    <Surface variant="boxed" title="확인 필요">
      <div className={overview.stack}>
        {failures.size > 0 && (
          <Banner tone="warning" title="읽지 못한 항목">
            <div className={styles.sourceFailures}>
              {[...failures].map(([message, names]) => (
                <div key={message}><span>{names.join(", ")}</span> · {message}</div>
              ))}
            </div>
          </Banner>
        )}
        {count || deliveries.length || passwordUnreadable || smtpOff ? (
          <ul className={styles.attention}>
            {count > 0 ? <li>
              <StatusBadge tone="error">열 수 없음</StatusBadge>
              <Link className={linkClassName()} href="/admin/secrets">저장된 비밀값</Link>
              <span className={overview.muted}>{count}개</span>
            </li> : null}
            {deliveries.map(({ id, name, kind, at, href }) => (
              <li key={`${href}/${id}`}>
                <StatusBadge tone="error">실패</StatusBadge>
                <Link className={linkClassName()} href={href}>{name}</Link>
                <span className={overview.muted}>{kind} · <Time value={at} precision="minutes" /></span>
              </li>
            ))}
            {(passwordUnreadable || smtpOff) && <li>
              <StatusBadge tone={passwordUnreadable ? "error" : "neutral"}>
                {passwordUnreadable ? "열 수 없음" : smtpReason === "disabled" ? "꺼짐" : "설정 안 됨"}
              </StatusBadge>
              <Link className={linkClassName()} href="/admin/settings/smtp">SMTP 설정</Link>
              <span className={overview.muted}>
                {passwordUnreadable ? "저장된 비밀번호를 다시 입력하세요." : `메일 수신처 ${activeCount}곳 사용 중`}
              </span>
            </li>}
          </ul>
        ) : failures.size === 0 ? <EmptyState description="확인할 항목이 없습니다." /> : null}
      </div>
    </Surface>
  );
}

export function AdminDashboard({ vm }: { vm: AdminDashboardVM }) {
  return (
    <section className={layout.page}>
      <PageHeader title="대시보드" />
      <div className={overview.sections}>
        <AccessCard vm={vm} />
        <div className={overview.overviewGrid}>
          <div className={overview.sectionStack}>
            <PendingCard pending={vm.pending} />
            <BackupCard backups={vm.backups} />
          </div>
          <AttentionCard vm={vm} />
        </div>
      </div>
    </section>
  );
}

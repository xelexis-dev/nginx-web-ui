import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { TimeZoneProvider } from "@/components/time/time";
import type { AdminDashboardVM } from "@/lib/admin-dashboard-read";
import { AdminDashboard } from "./admin-dashboard";

const at = "2026-12-17T01:42:00Z";
const empty: AdminDashboardVM = {
  users: { ok: true, data: { count: 0, roles: { admin: 0, editor: 0, viewer: 0 } } },
  pending: { ok: true, data: [] },
  activeTokens: { ok: true, data: 0 },
  connectedGateways: { ok: true, data: 0 },
  backups: { ok: true, data: {
    archives: [], keys: [], requests: [],
    storage: { code: null, freeBytes: null, requiredBytes: null },
    settings: {
      enabled: true, localTime: "03:00", keepScheduled: 7, timeZone: "UTC",
      restoreScheduleConfirmationRequired: false, location: "/var/lib/nginx-web-ui/backups",
      stale: false, lastResult: null, lastSuccessAt: null, nextRunAt: null, retryAt: null,
    },
  } },
  brokenSecrets: { ok: true, data: 0 },
  mail: { ok: true, data: { activeCount: 0, failures: [] } },
  failedWebhooks: { ok: true, data: [] },
  smtp: { ok: true, data: null },
};

function render(vm: AdminDashboardVM) {
  return renderToStaticMarkup(
    <TimeZoneProvider zone="America/New_York"><AdminDashboard vm={vm} /></TimeZoneProvider>,
  );
}

it("shows the four cards and the source empty states", () => {
  const html = render(empty);
  expect(html.match(/data-variant="boxed"/g)).toHaveLength(4);
  expect(html).toContain("승인을 기다리는 사람이 없습니다.");
  expect(html).toContain("확인할 항목이 없습니다.");
  expect(html).not.toContain("읽지 못했습니다:");
  expect(html).not.toContain("읽지 못한 항목");
});

it("marks failed KPI sources unavailable and uses the pending warning in both cards", () => {
  const html = render({ ...empty,
    pending: { ok: false, reason: "error", message: "승인 대기 오류" },
    activeTokens: { ok: false, reason: "error", message: "서버 토큰 오류" },
    connectedGateways: { ok: true, data: 12 },
  });
  expect(html.match(/읽지 못했습니다:/g)).toHaveLength(2);
  expect(html.match(/승인 대기 오류/g)).toHaveLength(2);
  expect(html).toContain("승인 대기 오류 · 서버 토큰 오류");
  expect(html).not.toContain("승인을 기다리는 사람이 없습니다.");
  expect(html).toMatch(/활성 서버 토큰[\s\S]*?<dd><span[^>]*>—<\/span>/);
  expect(html).toMatch(/연결된 게이트웨이[\s\S]*?<dd><span[^>]*>12<\/span>/);
});

it("shows the first five pending users with fallbacks and the configured time zone", () => {
  const html = render({ ...empty,
    pending: { ok: true, data: Array.from({ length: 6 }, (_, index) => ({
      id: String(index), createdAt: at, displayName: null,
      email: index ? `viewer${index}@example.test` : null,
      provider: index ? "GitHub" : null,
    })) },
    brokenSecrets: { ok: true, data: 3 },
    failedWebhooks: { ok: true, data: [{ id: "ops", name: "ops-alert", at }] },
    smtp: { ok: true, data: "password-unreadable" },
  });
  expect(html).toContain("(이름 없음)");
  expect(html).toContain("viewer4@example.test");
  expect(html).not.toContain("viewer5@example.test");
  expect(html).toContain("UTC-5");
  expect(html).toContain("열 수 없음");
  expect(html).toContain("ops-alert");
  expect(html).toContain("저장된 비밀번호를 다시 입력하세요.");
});

it("keeps an older archive with the same failure code out of the dashboard banner", () => {
  if (!empty.backups.ok) throw new Error("Backup fixture must be readable");
  const data = empty.backups.data;
  const html = render({ ...empty, backups: { ok: true, data: {
    ...data,
    archives: [{
      id: "failure", kind: "manual", createdAt: at, result: "backup_timeout", historical: false,
      fileName: null, keyId: null, sizeBytes: null, verifiedAt: null, label: null, filePresent: false,
    }],
    settings: { ...data.settings, lastResult: "backup_timeout", retryAt: at },
  } } });
  expect(html).toContain("마지막 백업에 실패했습니다");
  expect(html).not.toContain("수동 백업");
  expect(html).toContain('dateTime="2026-12-17T01:42:00.000Z"');
  expect(html).toContain("기록된 재시도");
  expect(html).toContain("지난 시각");
  expect(html).toContain("다음 정기 실행");
  expect(html).not.toContain("다음 시도");
});

it("shows one dashboard time when retry and next run describe the same instant", () => {
  if (!empty.backups.ok) throw new Error("Backup fixture must be readable");
  const data = empty.backups.data;
  const html = render({ ...empty, backups: { ok: true, data: {
    ...data, settings: { ...data.settings, retryAt: at, nextRunAt: "2026-12-17T10:42:00+09:00" },
  } } });
  expect(html.match(/dateTime="2026-12-17T01:42:00.000Z"/g)).toHaveLength(1);
  expect(html).toContain("기록된 재시도");
  expect(html).not.toContain("다음 정기 실행");
  expect(html).not.toContain("지난 시각");
});

it("preserves the backup read error without showing schedule facts", () => {
  const html = render({ ...empty, backups: { ok: false, reason: "error", message: "백업 조회 오류" } });
  expect(html).toContain("백업 조회 오류");
  expect(html).not.toContain("다음 정기 실행");
});

it("names a single unreadable source and keeps available attention results", () => {
  const html = render({
    ...empty,
    brokenSecrets: { ok: false, reason: "error", message: "API 응답을 읽지 못했습니다." },
    failedWebhooks: { ok: true, data: [{ id: "ops", name: "ops-alert", at }] },
  });
  expect(html).toContain("읽지 못한 항목");
  expect(html).toMatch(/저장된 비밀값<\/span> · API 응답을 읽지 못했습니다\./);
  expect(html).toContain("ops-alert");
  expect(html).not.toContain("확인할 항목이 없습니다.");
});

it("groups unreadable sources that share a reason and keeps other reasons on their own row", () => {
  const offline = { ok: false, reason: "error", message: "API 서버에 연결하지 못했습니다." } as const;
  const html = render({
    ...empty,
    brokenSecrets: offline,
    mail: offline,
    failedWebhooks: { ok: false, reason: "error", message: "API 응답을 읽지 못했습니다." },
    smtp: { ok: false, reason: "forbidden" },
  });
  expect(html).toMatch(/저장된 비밀값, 메일<\/span> · API 서버에 연결하지 못했습니다\./);
  expect(html.match(/API 서버에 연결하지 못했습니다\./g)).toHaveLength(1);
  expect(html).toMatch(/Webhook<\/span> · API 응답을 읽지 못했습니다\./);
  expect(html).toMatch(/SMTP 설정<\/span> · 권한이 없습니다\./);
  expect(html).not.toContain("확인할 항목이 없습니다.");
});

it.each([["disabled", "꺼짐"], ["not-configured", "설정 안 됨"]] as const)(
  "shows %s in a neutral SMTP row only with a known active recipient",
  (reason, label) => {
    const smtp = { ok: true, data: reason } as const;
    const html = render({ ...empty, smtp, mail: { ok: true, data: {
      activeCount: 2, failures: [{ id: "mail", name: "기존 수신처", at }],
    } } });
    expect(html).toMatch(new RegExp(`<li><span[^>]*data-tone="neutral"[^>]*><span[^>]*></span>${label}</span><a[^>]*href="/admin/settings/smtp"`));
    expect(html).toContain("메일 수신처 2곳 사용 중");
    expect(html).toContain("기존 수신처");
    expect(html).not.toContain("저장된 비밀번호를 다시 입력하세요.");

    const history = render({ ...empty, smtp, mail: { ok: true, data: {
      activeCount: 0, failures: [{ id: "mail", name: "기존 수신처", at }],
    } } });
    expect(history).toContain("기존 수신처");
    expect(history).not.toContain('href="/admin/settings/smtp"');

    const unread = render({ ...empty, smtp, mail: { ok: false, reason: "forbidden" } });
    expect(unread).toContain("읽지 못한 항목");
    expect(unread).not.toContain('href="/admin/settings/smtp"');
    expect(unread).not.toContain("확인할 항목이 없습니다.");
  },
);

it("keeps an unreadable SMTP password visible when mail cannot be read", () => {
  const html = render({ ...empty, mail: { ok: false, reason: "forbidden" },
    smtp: { ok: true, data: "password-unreadable" } });
  expect(html).toMatch(/<li><span[^>]*data-tone="error"[^>]*><span[^>]*><\/span>열 수 없음<\/span><a[^>]*href="\/admin\/settings\/smtp"/);
  expect(html).toContain("저장된 비밀번호를 다시 입력하세요.");
  expect(html).not.toContain("메일 수신처 0곳");
});

it("keeps mail failure history when SMTP cannot be read", () => {
  const html = render({ ...empty, smtp: { ok: false, reason: "forbidden" },
    mail: { ok: true, data: { activeCount: 1, failures: [{ id: "mail", name: "기존 수신처", at }] } },
  });
  expect(html).toContain("기존 수신처");
  expect(html).toMatch(/SMTP 설정<\/span> · 권한이 없습니다\./);
  expect(html).not.toContain('href="/admin/settings/smtp"');
});

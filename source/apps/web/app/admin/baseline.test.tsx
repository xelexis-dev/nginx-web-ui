import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RoleBadge } from "@/components/role-badge";
import { UserList } from "./users/user-list";
import { ProviderListView } from "./oauth/provider-list";
import { AdminUserResultNotice } from "./users/admin-two-factor";
import { UserDetailView } from "./users/user-detail";
import { SecurityForm } from "./security/security-form";
import { RecipientDetailView } from "./notifications/mail/recipient-detail";
import { RecipientListView } from "./notifications/mail/recipient-list";
import { WebhookDetailView } from "./notifications/webhooks/webhook-detail";
import { WebhookListView } from "./notifications/webhooks/webhook-list";
import { PendingListView } from "./pending/pending-list";
import {
  foldCertificateRows,
  type SecretRow,
  SecretsHealthView,
} from "./secrets/secrets-health";
import { KeysPageView } from "./backups/keys/key-pages";

vi.mock("@/lib/use-api-action", () => ({
  useApiAction: () => async () => ({ ok: false }),
}));

it("opts entity tables into comfortable stacked rows without adding user actions", () => {
  const html = renderToStaticMarkup(
    <UserList
      selfUserId="self"
      items={[
        {
          id: "self",
          email: "owner@example.test",
          displayName: null,
          role: "admin",
          enabled: true,
          approved: true,
          methods: "비밀번호",
          createdAt: "2026-11-16",
          lastSeenAt: null,
        },
      ]}
    />,
  );
  expect(html).toContain('data-density="comfortable"');
  expect(html).toContain('data-narrow="stacked"');
  // Admin lists have no totals strip, and a lone list Surface is untitled (design review B-15).
  expect(html).not.toContain('data-layout="strip"');
  expect(html).not.toContain("surfaceHeader");
  expect(html.split("<tbody>")[1]!.match(/data-label="[^"]+"/g)).toEqual(
    ["로그인 방식", "역할", "상태", "마지막 접속", "만든 때"].map((label) => `data-label="${label}"`),
  );
  expect(html).toMatch(/>상태<\/th><th[^>]*>마지막 접속(<span[^>]*>[^<]*<\/span>)?<\/th><th[^>]*>만든 때(<span[^>]*>[^<]*<\/span>)?<\/th>/);
  expect(html).not.toContain("마지막 admin 삭제/강등");
  expect(html).toContain('href="/admin/users/self"');
  expect(html.split("<tbody>")[1]).not.toContain("<button");
  // B-19: the signed-in user's row carries a neutral tag 「나」 after the name.
  expect(html).toMatch(/owner@example\.test<\/a> <span[^>]*data-tone="neutral"[^>]*>나<\/span>/);
  expect(html).not.toContain("(나)");
  const providers = renderToStaticMarkup(
    <ProviderListView providers={[]} toggleForm={() => null} />,
  );
  expect(providers).toContain('data-density="comfortable"');
  expect(providers).not.toContain('data-layout="strip"');
  expect(providers).not.toContain("surfaceHeader");
  expect(providers).toContain('data-narrow="stacked"');
});

it("a lone admin list has no totals strip and an untitled Surface", () => {
  for (const view of [
    <UserList items={[]} selfUserId="self" />,
    <ProviderListView providers={[]} toggleForm={() => null} />,
    <RecipientListView recipients={[]} mailer={{ ok: true }} />,
    <WebhookListView targets={[]} />,
    <KeysPageView keys={[]} />,
  ]) {
    const html = renderToStaticMarkup(view);
    expect(html).toContain("<table");
    expect(html).not.toContain('data-layout="strip"');
    expect(html).not.toContain("surfaceHeader");
  }
});

it("mail and webhook lists are comfortable entity lists that stack with a labelled status", () => {
  const at = new Date("2026-12-05T09:00:00Z");
  for (const html of [
    renderToStaticMarkup(
      <RecipientListView
        recipients={[{ id: "r1", label: null, address: "ops@example.test", events: ["apply.failed"], enabled: true, lastAttemptAt: null, lastError: null } as never]}
        mailer={{ ok: true }}
      />,
    ),
    renderToStaticMarkup(
      <WebhookListView
        targets={[{ id: "w1", name: "운영 알림", format: "discord", events: ["apply.failed"], enabled: true, lastAttemptAt: at, lastError: null, lastStatus: 204 } as never]}
      />,
    ),
  ]) {
    expect(html).toContain('data-density="comfortable"');
    expect(html).toContain('data-narrow="stacked"');
    expect(html).toMatch(/data-cell="status"[^>]*data-label="상태"|data-label="상태"[^>]*data-cell="status"/);
  }
});

it("shows a dash, not a sentence, for an alert that was never sent", () => {
  const never = { events: [], enabled: true, lastAttemptAt: null, lastSuccessAt: null, lastError: null, lastStatus: null };
  for (const html of [
    renderToStaticMarkup(<RecipientListView recipients={[{ ...never, id: "r1", label: null, address: "ops@example.test" } as never]} mailer={{ ok: true }} />),
    renderToStaticMarkup(<WebhookListView targets={[{ ...never, id: "w1", name: "운영 알림", format: "discord" } as never]} />),
  ]) {
    expect(html).toMatch(/data-label="마지막 알림"[^>]*>—<\/td>/);
  }
});

it("marks only a failed last alert in the webhook list, a success is plain text", () => {
  const cell = (lastError: string | null) => {
    const html = renderToStaticMarkup(
      <WebhookListView
        targets={[{ id: "w1", name: "운영 알림", format: "discord", events: [], enabled: true, lastAttemptAt: "2026-12-05T09:00:00Z", lastError, lastStatus: lastError ? 503 : 204 } as never]}
      />,
    );
    return html.match(/<td[^>]*data-label="마지막 알림"[^>]*>(.*?)<\/td>/)?.[1];
  };
  expect(cell(null)).toMatch(/^<span>성공 \(HTTP 204\) · <time/);
  expect(cell(null)).not.toContain("data-tone");
  expect(cell("HTTP 503")).toMatch(/^<span[^>]*data-tone="error"[^>]*><span[^>]*aria-hidden="true"><\/span>실패 · <time/);
});

it("shows the chosen events of a recipient and a webhook as tags without the mark of an off state", () => {
  const row = { id: "r1", enabled: true, events: ["cert.failed"], lastAttemptAt: null, lastSuccessAt: null, lastError: null, lastStatus: null };
  for (const html of [
    renderToStaticMarkup(
      <RecipientDetailView recipient={{ ...row, label: null, address: "ops@example.test" } as never} events={row.events} detailActions={null} />,
    ),
    renderToStaticMarkup(
      <WebhookDetailView target={{ ...row, name: "운영 알림", format: "discord" } as never} maskedUrl={null} headerNames={[]} events={row.events} detailActions={null} />,
    ),
  ])
    expect(html).toMatch(/<span[^>]*data-tag=""[^>]*>인증서 · 발급 실패<\/span>/);
});

it("keeps every empty admin list inside a spanning table row", () => {
  for (const view of [
    <UserList items={[]} selfUserId="self" />,
    <ProviderListView providers={[]} toggleForm={() => null} />,
    <RecipientListView recipients={[]} mailer={{ ok: true }} />,
    <WebhookListView targets={[]} />,
    <PendingListView
      pending={[]}
      approvalForm={() => null}
      rejectionForm={() => null}
    />,
  ]) {
    const html = renderToStaticMarkup(view);
    expect(html).toMatch(
      /<tbody><tr[^>]*><td[^>]*colSpan="[456]"[^>]*><div[^>]*><p/,
    );
    expect(html).not.toContain("emptyCell");
  }
});

it("links directly to backups from the key protection section", () => {
  const html = renderToStaticMarkup(<SecretsHealthView rows={[]} broken={[]} plaintext={[]} />);
  expect(html).toMatch(/>열쇠를 지키는 법<\/h2>.*?<div[^>]*><a(?=[^>]*class=)[^>]*href="\/admin\/backups"[^>]*>백업<\/a>/);
});

it("renders status outside the user heading and preserves sensitive-data boundaries", () => {
  const html = renderToStaticMarkup(
    <UserDetailView
      user={{
        id: "u",
        email: "owner@example.test",
        displayName: null,
        role: "admin",
        enabled: true,
        approved: true,
        hasPassword: true,
        totpEnabled: false,
        createdAt: "2026-11-16T00:00:00Z",
        lastSeenAt: null,
      }}
      isSelf={false}
      detailActions={null}
    />,
  );
  expect(html).toMatch(
    /<h1[^>]*>owner@example.test<\/h1><span[^>]*data-tone="success"/,
  );
});

it("renders the policy as three switch fields named by target with unchanged names and independent secondary submit", () => {
  const html = renderToStaticMarkup(
    <SecurityForm requireAdmin requireUser={false} requireOauth={false} />,
  );
  expect(html).not.toContain("OAuth 로 로그인한 사용자에게도 이 앱의 2단계 인증을 요구합니다.</");
  expect(html).not.toContain("역할과 무관한 별개 축입니다");
  expect(html).not.toContain("<li");
  expect(html.match(/data-span="4"/g)).toHaveLength(3);
  for (const target of ["관리자 계정", "일반 계정", "OAuth 로그인"])
    expect(html).toContain(`>${target}</span>`);
  expect(html).not.toContain("data-wide");
  for (const [name, value] of [
    ["require2faAdmin", "true"],
    ["require2faUser", "false"],
    ["require2faOauth", "false"],
  ]) {
    expect(html).toContain(`name="${name}" value="${value}"`);
  }
  expect(html.match(/type="submit"/g)).toHaveLength(1);
  expect(html).not.toContain("nwui-btn-primary");
});

it("labels every stacked provider value and control without reordering columns", () => {
  const html = renderToStaticMarkup(
    <ProviderListView
      providers={[
        {
          id: "oidc",
          name: "회사 로그인",
          issuer: "https://identity.example.test",
          clientId: "nwui",
          scope: "openid",
          enabled: true,
          sortOrder: 0,
          linkedUsers: 2,
        },
      ]}
      toggleForm={() => <button type="button">사용 중지</button>}
    />,
  );
  const cells = html.split("<tbody>")[1]!.match(/<td\b[^>]*>/g)!;
  expect(cells).toHaveLength(5);
  expect(cells[0]).toContain('data-cell="primary"');
  expect(
    cells.slice(1).map((cell) => cell.match(/data-label="([^"]+)"/)?.[1]),
  ).toEqual(["로그인 서버 주소", "연동된 사용자", "상태", "작업"]);
});

it("places one redirect notice between the header and detail sections", () => {
  const html = renderToStaticMarkup(
    <UserDetailView
      user={{
        id: "u",
        email: "owner@example.test",
        displayName: null,
        role: "admin",
        enabled: true,
        approved: true,
        hasPassword: true,
        totpEnabled: false,
        createdAt: "2026-11-16T00:00:00Z",
        lastSeenAt: null,
      }}
      isSelf={false}
      detailActions={null}
      result={<AdminUserResultNotice message="redirect result" />}
    />,
  );
  expect(html.match(/data-tone="success"[^>]*role="status"/g)).toHaveLength(1);
  expect(html.indexOf("redirect result")).toBeGreaterThan(
    html.indexOf("</header>"),
  );
  expect(html.indexOf("redirect result")).toBeLessThan(html.indexOf("<dl"));
});

it.each(["admin", "editor", "viewer"] as const)("uses the shared neutral tag for %s", role => {
  const html = renderToStaticMarkup(<RoleBadge role={role} />);
  expect(html).toContain('data-tone="neutral"');
  expect(html).toContain('data-tag=""');
  expect(html).not.toMatch(new RegExp(`class="[^"]*${role}`));
  expect(html).toContain(`>${role}</span>`);
});

it.each([
  ["2026-11-30T07:14:00Z", "2026-11-30 16:14"],
  ["2025-03-12T10:32:00Z", "2025-03-12 19:32"],
  [null, "—"],
])("shows the same access time in the list and detail (%s)", (lastSeenAt, shown) => {
  const user = {
    id: "u", email: "admin@example.test", displayName: null, role: "admin" as const,
    approved: true, enabled: true, hasPassword: true, totpEnabled: false,
    lastSeenAt, methods: "비밀번호", createdAt: "2024-02-16T00:00:00Z",
  };
  // The test runs with TZ=Asia/Seoul: the column head carries UTC+9 once, the detail value carries its own.
  const list = renderToStaticMarkup(<UserList items={[user]} selfUserId="u" />);
  expect(list).toMatch(new RegExp(`data-label="마지막 접속">(<time[^>]*>)?${shown}`));
  expect(list).toMatch(/data-label="만든 때"><time[^>]*>2024-02-16 09:00</);
  expect(list).toMatch(/>만든 때<span[^>]*> UTC\+9<\/span><\/th>/);
  const detail = renderToStaticMarkup(<UserDetailView user={user} isSelf detailActions={null} />);
  expect(detail).toMatch(new RegExp(`>마지막 접속</dt><dd[^>]*class="[^"]+">(<time[^>]*>)?${shown}`));
});

const certificateRow: SecretRow = {
  group: "인증서",
  label: "a.example.test, b.example.test",
  state: "sealed-ok",
  recovery: "인증서를 다시 발급하세요.",
  href: "/certificates/a",
};

it("folds healthy certificate rows using distinct names and the correct link", () => {
  expect(foldCertificateRows([])).toEqual([]);
  expect(foldCertificateRows([certificateRow])).toEqual([
    { ...certificateRow, label: "a.example.test 외 1건" },
  ]);

  const singleName = { ...certificateRow, label: "a.example.test" };
  expect(foldCertificateRows([singleName])).toEqual([singleName]);
  expect(foldCertificateRows([singleName, { ...singleName, href: "/certificates/b" }])).toEqual([
    { ...singleName, href: "/certificates" },
  ]);
  expect(foldCertificateRows([
    certificateRow,
    { ...certificateRow, label: "b.example.test, c.example.test", href: "/certificates/b" },
  ])).toEqual([
    { ...certificateRow, label: "a.example.test 외 2건", href: "/certificates" },
  ]);
});

it("groups certificate kinds in order and keeps every non-healthy row separate", () => {
  const token: SecretRow = { ...certificateRow, group: "Cloudflare 토큰", label: "token.example.test" };
  const broken: SecretRow = { ...certificateRow, state: "sealed-broken" };
  const plaintext: SecretRow = { ...certificateRow, label: "plain.example.test", state: "plaintext" };
  const absent: SecretRow = { ...token, label: "absent.example.test", state: "absent" };
  const oauth: SecretRow = { ...certificateRow, group: "OAuth 로그인", label: "Provider A", href: "/admin/oauth/a" };
  const otherOauth: SecretRow = { ...oauth, label: "Provider B", href: "/admin/oauth/b" };

  expect(foldCertificateRows([broken, plaintext])).toEqual([
    { ...broken, label: "a.example.test 외 1건" },
    plaintext,
  ]);
  expect(foldCertificateRows([
    absent, oauth, broken, token, plaintext, otherOauth, certificateRow,
  ])).toEqual([
    { ...certificateRow, label: "a.example.test 외 1건" },
    { ...broken, label: "a.example.test 외 1건" },
    plaintext,
    token, absent, oauth, otherOauth,
  ]);
});

it("renders three secret columns and no action labels in empty and populated tables", () => {
  const broken: SecretRow = { ...certificateRow, state: "sealed-broken" };
  const empty = renderToStaticMarkup(<SecretsHealthView rows={[]} broken={[]} plaintext={[]} />);
  const filled = renderToStaticMarkup(<SecretsHealthView rows={[broken]} broken={[broken]} plaintext={[]} />);
  expect(empty).toMatch(/<tbody><tr[^>]*><td[^>]*colSpan="3"/);
  expect(filled).toMatch(/<th[^>]*>구분<\/th><th[^>]*>대상<\/th><th[^>]*>상태<\/th><\/tr>/);
  expect(empty).not.toContain("조치");
  expect(filled).not.toContain("조치");
  expect(filled).not.toContain("되살리는 법");
});

it("shows one recovery line per kind and keeps the count of broken values (B-08)", () => {
  const broken: SecretRow = { group: "SMTP", label: "비밀번호", state: "sealed-broken", recovery: "다시 입력" };
  const otherBroken: SecretRow = { ...broken, label: "예비 비밀번호" };
  const plaintext: SecretRow = { ...broken, label: "평문 비밀번호", state: "plaintext" };
  const html = renderToStaticMarkup(
    <SecretsHealthView rows={[broken, otherBroken, plaintext]} broken={[broken, otherBroken]} plaintext={[plaintext]} />,
  );
  const error = html.indexOf('data-tone="error"');
  const warning = html.indexOf('data-tone="warning"');
  expect(error).toBeGreaterThan(-1);
  expect(warning).toBeGreaterThan(error);
  expect(html).toMatch(/data-tone="error"[^>]*role="alert">[^]*?>2개 값을 열 수 없습니다\.<\/p>[^]*?SMTP: 다시 입력/);
  expect(html.match(/SMTP: 다시 입력/g)).toHaveLength(1);
  expect(html.slice(error, warning)).not.toContain("<ul");
  expect(html).toMatch(/data-tone="warning"[^>]*role="status">[^]*?>1개 값이 아직 평문입니다\.<\/p>[^]*?데이터베이스 사본만으로 읽힐 수 있습니다\./);
});

it("puts a broken certificate before its token in the table and recovery list", () => {
  const broken: SecretRow = { ...certificateRow, state: "sealed-broken" };
  const token: SecretRow = { ...broken, group: "Cloudflare 토큰", recovery: "토큰을 다시 입력하세요." };
  const rows = [token, broken, { ...broken, label: "c.example.test" }];
  const html = renderToStaticMarkup(<SecretsHealthView rows={rows} broken={rows} plaintext={[]} />);

  expect(html).toContain("3개 값을 열 수 없습니다.");
  const table = html.slice(html.indexOf("<tbody>"), html.indexOf("</tbody>"));
  const groups = [...table.matchAll(/data-label="구분">([^<]+)/g)].map((match) => match[1]);
  expect(groups).toEqual(["인증서", "인증서", "Cloudflare 토큰"]);
  expect(html).toMatch(/<ul[^>]*><li><strong>인증서:<\/strong> 인증서를 다시 발급하세요\.<\/li><li><strong>Cloudflare 토큰:<\/strong> 토큰을 다시 입력하세요\.<\/li><\/ul>/);
  expect(html.match(/인증서를 다시 발급하세요\./g)).toHaveLength(1);
});

it.each([true, false])("says in the facts why one's own account cannot be switched off or deleted (isSelf=%s)", (isSelf) => {
  const html = renderToStaticMarkup(
    <UserDetailView
      user={{ id: "u", email: "owner@example.test", displayName: null, role: "admin", enabled: true, approved: true, hasPassword: true, totpEnabled: false, createdAt: "2026-11-16T00:00:00Z", lastSeenAt: null }}
      isSelf={isSelf}
      detailActions={null}
    />,
  );
  const wide = [...html.matchAll(/<div[^>]*data-wide=""[^>]*><dt>([^<]*)<\/dt><dd[^>]*>([^<]*)<\/dd>/g)].map((fact) => [fact[1], fact[2]]);
  expect(wide).toEqual(isSelf ? [["비활성화", "본인 계정은 비활성화할 수 없습니다."], ["삭제", "본인 계정은 삭제할 수 없습니다."]] : []);
});

it("puts the self tag after the user title, outside h1, before the status (B-19)", () => {
  const html = renderToStaticMarkup(
    <UserDetailView
      user={{ id: "u", email: "owner@example.test", displayName: null, role: "admin", enabled: true, approved: true, hasPassword: true, totpEnabled: false, createdAt: "2026-11-16T00:00:00Z", lastSeenAt: null }}
      isSelf
      detailActions={null}
    />,
  );
  expect(html).toMatch(/<h1[^>]*>owner@example\.test<\/h1><span[^>]*data-tone="neutral"[^>]*>나<\/span><span[^>]*data-tone="success"/);
  expect(html).not.toContain("(나)");
});
